use crate::credentials;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, State};
use zeroize::Zeroizing;

pub struct TerminalSession {
    master: Box<dyn MasterPty>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Box<dyn Child + Send + Sync>,
}

pub struct TerminalManager {
    sessions: Arc<Mutex<HashMap<String, TerminalSession>>>,
}

impl Default for TerminalManager {
    fn default() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

#[derive(Clone, Serialize)]
struct TerminalOutput {
    session_id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct TerminalExit {
    session_id: String,
}

fn shell_command(kind: Option<&str>) -> CommandBuilder {
    #[cfg(windows)]
    {
        match kind {
            Some("pwsh") => {
                let exe = if which_on_path("pwsh.exe") { "pwsh.exe" } else { "powershell.exe" };
                let mut c = CommandBuilder::new(exe);
                c.arg("-NoLogo");
                return c;
            }
            Some("wsl") => return CommandBuilder::new("wsl.exe"),
            Some("cmd") => return CommandBuilder::new("cmd.exe"),
            _ => {}
        }
        let shell = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string());
        CommandBuilder::new(shell)
    }

    #[cfg(not(windows))]
    {
        let _ = kind;
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
        CommandBuilder::new(shell)
    }
}

#[cfg(windows)]
fn which_on_path(name: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(name).is_file()))
        .unwrap_or(false)
}

pub(crate) fn validate_ssh_target(
    host: &str,
    username: &str,
    port: u16,
) -> Result<(), &'static str> {
    if host.is_empty()
        || host.starts_with('-')
        || host
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
    {
        return Err("Enter a valid SSH host name or IP address.");
    }
    if username.starts_with('-')
        || username.contains('@')
        || username
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
    {
        return Err("Enter a valid SSH username.");
    }
    if port == 0 {
        return Err("SSH port must be between 1 and 65535.");
    }
    Ok(())
}

pub(crate) fn validate_private_key_path(path: &str) -> Result<(), String> {
    if path.trim().is_empty() || path.chars().any(char::is_control) || !Path::new(path).is_file() {
        return Err("The selected private key file could not be found.".to_string());
    }
    Ok(())
}

fn ssh_command_with_auth(
    host: &str,
    username: &str,
    port: u16,
    auth_method: &str,
    private_key_path: Option<&str>,
) -> CommandBuilder {
    let mut command = CommandBuilder::new("ssh");
    command.args([
        "-o",
        "StrictHostKeyChecking=ask",
        "-o",
        "ConnectTimeout=10",
        "-p",
    ]);
    command.arg(port.to_string());
    if let Some(identity_file) = private_key_path {
        command.arg("-i");
        command.arg(identity_file);
        command.args(["-o", "IdentitiesOnly=yes"]);
    }
    match auth_method {
        "password" => {
            command.args([
                "-o",
                "PreferredAuthentications=password,keyboard-interactive",
            ]);
        }
        "privateKey" => {
            command.args(["-o", "PreferredAuthentications=publickey"]);
        }
        _ => {}
    }
    if !username.is_empty() {
        command.args(["-l", username]);
    }
    command.arg(host);
    command
}

fn append_and_detect_password_prompt(
    buffer: &mut Vec<u8>,
    chunk: &[u8],
    username: &str,
    host: &str,
) -> bool {
    const MAX_PROMPT_BYTES: usize = 256;
    buffer.extend_from_slice(chunk);
    if buffer.len() > MAX_PROMPT_BYTES {
        let excess = buffer.len() - MAX_PROMPT_BYTES;
        buffer.drain(..excess);
    }

    let output = String::from_utf8_lossy(buffer).to_ascii_lowercase();
    let line = output
        .trim_end()
        .rsplit(['\r', '\n'])
        .next()
        .unwrap_or_default();
    let expected_suffix = format!("{}'s password:", host.to_ascii_lowercase());
    let Some(prefix) = line.strip_suffix(&expected_suffix) else {
        return false;
    };
    let prefix = prefix.trim_end();
    if username.is_empty() {
        prefix.strip_suffix('@').is_some_and(|user| {
            !user.is_empty() && !user.contains('@') && !user.chars().any(char::is_whitespace)
        })
    } else {
        prefix == format!("{}@", username.to_ascii_lowercase())
    }
}

fn spawn_terminal(
    app: AppHandle,
    manager: &TerminalManager,
    command: CommandBuilder,
    saved_password: Option<String>,
    password_prompt_target: Option<(String, String)>,
) -> Result<String, String> {
    let saved_password = saved_password.map(Zeroizing::new);
    let session_id = format!(
        "terminal-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos()
    );

    let pty = native_pty_system();
    let pair = pty
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| error.to_string())?;

    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| format!("Could not start terminal process: {error}"))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| error.to_string())?;
    let writer = Arc::new(Mutex::new(
        pair.master
            .take_writer()
            .map_err(|error| error.to_string())?,
    ));
    let output_writer = Arc::clone(&writer);
    let output_session_id = session_id.clone();
    let output_app = app.clone();

    std::thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        let mut prompt_buffer = Vec::new();
        let mut saved_password = saved_password;
        let password_prompt_target = password_prompt_target;
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    let data = String::from_utf8_lossy(&buffer[..count]).to_string();
                    let should_send_password = saved_password.is_some()
                        && password_prompt_target
                            .as_ref()
                            .is_some_and(|(username, host)| {
                                append_and_detect_password_prompt(
                                    &mut prompt_buffer,
                                    &buffer[..count],
                                    username,
                                    host,
                                )
                            });
                    let _ = output_app.emit(
                        "terminal-output",
                        TerminalOutput {
                            session_id: output_session_id.clone(),
                            data,
                        },
                    );
                    if should_send_password {
                        if let Some(password) = saved_password.take() {
                            let result = output_writer
                                .lock()
                                .map_err(|_| {
                                    io::Error::new(
                                        io::ErrorKind::Other,
                                        "terminal writer lock failed",
                                    )
                                })
                                .and_then(|mut writer| {
                                    writer.write_all(password.as_bytes())?;
                                    writer.write_all(b"\n")
                                });
                            if let Err(error) = result {
                                let _ = output_app.emit(
                                    "terminal-output",
                                    TerminalOutput {
                                        session_id: output_session_id.clone(),
                                        data: format!(
                                            "\r\n[Iridium: could not submit the saved SSH password: {error}]\r\n"
                                        ),
                                    },
                                );
                            }
                        }
                    }
                }
                Err(_) => break,
            }
        }

        let _ = output_app.emit(
            "terminal-exit",
            TerminalExit {
                session_id: output_session_id,
            },
        );
    });

    let session = TerminalSession {
        master: pair.master,
        writer,
        child,
    };

    let mut sessions = manager
        .sessions
        .lock()
        .map_err(|_| "Terminal state lock failed".to_string())?;
    sessions.insert(session_id.clone(), session);
    Ok(session_id)
}

#[tauri::command]
pub fn create_terminal(
    app: AppHandle,
    manager: State<'_, TerminalManager>,
    shell: Option<String>,
) -> Result<String, String> {
    spawn_terminal(app, &manager, shell_command(shell.as_deref()), None, None)
}

#[tauri::command]
pub fn create_ssh_terminal(
    host: String,
    username: String,
    port: u16,
    host_id: String,
    auth_method: String,
    private_key_path: Option<String>,
    app: AppHandle,
    manager: State<'_, TerminalManager>,
) -> Result<String, String> {
    validate_ssh_target(&host, &username, port).map_err(str::to_string)?;
    let identity_file = if auth_method == "privateKey" {
        let path = private_key_path
            .as_deref()
            .filter(|path| !path.trim().is_empty())
            .ok_or_else(|| "Choose a private key file for this connection.".to_string())?;
        validate_private_key_path(path)?;
        Some(path)
    } else {
        None
    };
    if !matches!(auth_method.as_str(), "agent" | "password" | "privateKey") {
        return Err("Choose a supported SSH authentication method.".to_string());
    }
    let saved_password = if auth_method == "password" {
        credentials::get_ssh_password(&host_id)?
    } else {
        None
    };
    let command = ssh_command_with_auth(&host, &username, port, &auth_method, identity_file);
    let password_prompt_target = saved_password.as_ref().map(|_| (username, host));
    spawn_terminal(
        app,
        &manager,
        command,
        saved_password,
        password_prompt_target,
    )
}

#[tauri::command]
pub fn write_terminal(
    session_id: String,
    data: String,
    manager: State<'_, TerminalManager>,
) -> Result<(), String> {
    let sessions = manager
        .sessions
        .lock()
        .map_err(|_| "Terminal state lock failed".to_string())?;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| "Terminal session not found".to_string())?;
    let mut writer = session
        .writer
        .lock()
        .map_err(|_| "Terminal writer lock failed".to_string())?;
    writer
        .write_all(data.as_bytes())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn resize_terminal(
    session_id: String,
    cols: u16,
    rows: u16,
    manager: State<'_, TerminalManager>,
) -> Result<(), String> {
    let sessions = manager
        .sessions
        .lock()
        .map_err(|_| "Terminal state lock failed".to_string())?;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| "Terminal session not found".to_string())?;
    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn close_terminal(
    session_id: String,
    manager: State<'_, TerminalManager>,
) -> Result<(), String> {
    let mut sessions = manager
        .sessions
        .lock()
        .map_err(|_| "Terminal state lock failed".to_string())?;
    if let Some(mut session) = sessions.remove(&session_id) {
        session.child.kill().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{append_and_detect_password_prompt, validate_ssh_target};

    #[test]
    fn accepts_hostname_and_ipv6_targets() {
        assert!(validate_ssh_target("server.example.net", "deploy", 22).is_ok());
        assert!(validate_ssh_target("2001:db8::1", "", 2222).is_ok());
    }

    #[test]
    fn rejects_hosts_that_could_be_parsed_as_options() {
        assert!(validate_ssh_target("-oProxyCommand=malicious", "deploy", 22).is_err());
        assert!(validate_ssh_target("server name", "deploy", 22).is_err());
    }

    #[test]
    fn rejects_invalid_usernames_and_ports() {
        assert!(validate_ssh_target("server", "-oProxyCommand=x", 22).is_err());
        assert!(validate_ssh_target("server", "user@host", 22).is_err());
        assert!(validate_ssh_target("server", "user", 0).is_err());
    }

    #[test]
    fn detects_password_prompts_across_output_chunks_without_matching_passphrases() {
        let mut buffer = Vec::new();
        assert!(!append_and_detect_password_prompt(
            &mut buffer,
            b"deploy@server's pass",
            "deploy",
            "server"
        ));
        assert!(append_and_detect_password_prompt(
            &mut buffer,
            b"word: ",
            "deploy",
            "server"
        ));

        buffer.clear();
        assert!(!append_and_detect_password_prompt(
            &mut buffer,
            b"Enter passphrase for key '/home/user/id_ed25519': ",
            "deploy",
            "server"
        ));
        buffer.clear();
        assert!(!append_and_detect_password_prompt(
            &mut buffer,
            b"Enter password: ",
            "deploy",
            "server"
        ));
        buffer.clear();
        assert!(!append_and_detect_password_prompt(
            &mut buffer,
            b"notdeploy@server's password: ",
            "deploy",
            "server"
        ));
        buffer.clear();
        assert!(!append_and_detect_password_prompt(
            &mut buffer,
            b"deploy@other-server's password: ",
            "deploy",
            "server"
        ));
    }
}
