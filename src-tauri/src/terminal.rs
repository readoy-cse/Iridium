use crate::credentials;
use crate::telnet::{self, TelnetFilter};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    net::{Shutdown, TcpStream, ToSocketAddrs},
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, State};
use zeroize::Zeroizing;

/// Shared state of a Telnet connection (socket plus window-size reporting).
struct TelnetLink {
    stream: Mutex<TcpStream>,
    size: Mutex<(u16, u16)>,
    naws: AtomicBool,
}

impl TelnetLink {
    fn send_raw(&self, bytes: &[u8]) -> io::Result<()> {
        let mut stream = self
            .stream
            .lock()
            .map_err(|_| io::Error::other("telnet socket lock failed"))?;
        stream.write_all(bytes)
    }

    fn send_size(&self) -> io::Result<()> {
        let (cols, rows) = *self
            .size
            .lock()
            .map_err(|_| io::Error::other("telnet size lock failed"))?;
        self.send_raw(&telnet::naws_packet(cols, rows))
    }
}

struct TelnetWriter(Arc<TelnetLink>);

impl Write for TelnetWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.send_raw(&telnet::encode_input(buf))?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub struct TerminalSession {
    master: Option<Box<dyn MasterPty>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    child: Option<Box<dyn Child + Send + Sync>>,
    telnet: Option<Arc<TelnetLink>>,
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

/// A shell chosen in Settings: an executable path (or a command on PATH) plus arguments.
fn custom_shell(path: &str, args: &[String]) -> Result<CommandBuilder, String> {
    crate::shells::validate_shell(path)?;
    let mut command = CommandBuilder::new(path);
    let stem = Path::new(path)
        .file_stem()
        .map(|name| name.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if args.is_empty() && matches!(stem.as_str(), "pwsh" | "powershell") {
        command.arg("-NoLogo");
    }
    for arg in args.iter().filter(|arg| !arg.chars().any(char::is_control)) {
        command.arg(arg);
    }
    Ok(command)
}

fn shell_command(kind: Option<&str>, args: &[String]) -> Result<CommandBuilder, String> {
    if let Some(path) = kind.filter(|kind| !matches!(*kind, "" | "pwsh" | "wsl" | "cmd")) {
        return custom_shell(path, args);
    }
    Ok(builtin_shell(kind))
}

fn builtin_shell(kind: Option<&str>) -> CommandBuilder {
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
        master: Some(pair.master),
        writer,
        child: Some(child),
        telnet: None,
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
    shell_args: Option<Vec<String>>,
    cwd: Option<String>,
) -> Result<String, String> {
    let mut command = shell_command(shell.as_deref(), &shell_args.unwrap_or_default())?;
    if let Some(path) = cwd.filter(|path| !path.trim().is_empty()) {
        let directory = Path::new(&path);
        if !directory.is_dir() {
            return Err("The terminal working directory could not be found.".to_string());
        }
        command.cwd(directory);
    }
    spawn_terminal(app, &manager, command, None, None)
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

/// Converts bytes to text, keeping an incomplete trailing UTF-8 sequence in `pending`.
fn take_utf8(pending: &mut Vec<u8>, incoming: &[u8]) -> String {
    pending.extend_from_slice(incoming);
    match std::str::from_utf8(pending) {
        Ok(text) => {
            let text = text.to_string();
            pending.clear();
            text
        }
        Err(error) if error.error_len().is_none() => {
            let valid = error.valid_up_to();
            let text = String::from_utf8_lossy(&pending[..valid]).to_string();
            pending.drain(..valid);
            text
        }
        Err(_) => {
            let text = String::from_utf8_lossy(pending).to_string();
            pending.clear();
            text
        }
    }
}

#[tauri::command]
pub async fn create_telnet_terminal(
    host: String,
    port: u16,
    app: AppHandle,
    manager: State<'_, TerminalManager>,
) -> Result<String, String> {
    if host.is_empty()
        || host.starts_with('-')
        || host.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("Enter a valid Telnet host name or IP address.".to_string());
    }
    if port == 0 {
        return Err("Telnet port must be between 1 and 65535.".to_string());
    }

    let target = host.clone();
    let stream = tauri::async_runtime::spawn_blocking(move || -> Result<TcpStream, String> {
        let addresses = (target.as_str(), port)
            .to_socket_addrs()
            .map_err(|error| format!("Could not resolve {target}: {error}"))?;
        let mut last_error = None;
        for address in addresses {
            match TcpStream::connect_timeout(&address, Duration::from_secs(10)) {
                Ok(stream) => return Ok(stream),
                Err(error) => last_error = Some(error),
            }
        }
        Err(match last_error {
            Some(error) => format!("Could not connect to {target}:{port}: {error}"),
            None => format!("No address found for {target}"),
        })
    })
    .await
    .map_err(|error| error.to_string())??;

    let _ = stream.set_nodelay(true);
    let mut reader = stream.try_clone().map_err(|error| error.to_string())?;
    let link = Arc::new(TelnetLink {
        stream: Mutex::new(stream),
        size: Mutex::new((80, 24)),
        naws: AtomicBool::new(false),
    });
    let writer: Arc<Mutex<Box<dyn Write + Send>>> =
        Arc::new(Mutex::new(Box::new(TelnetWriter(Arc::clone(&link)))));
    let session_id = format!(
        "terminal-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos()
    );

    let thread_link = Arc::clone(&link);
    let thread_id = session_id.clone();
    std::thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        let mut filter = TelnetFilter::default();
        let mut pending = Vec::new();
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    let (mut data, mut replies) = (Vec::new(), Vec::new());
                    filter.feed(&buffer[..count], &mut data, &mut replies);
                    if !replies.is_empty() {
                        let _ = thread_link.send_raw(&replies);
                    }
                    if filter.naws_requested {
                        filter.naws_requested = false;
                        thread_link.naws.store(true, Ordering::SeqCst);
                        let _ = thread_link.send_size();
                    }
                    let text = take_utf8(&mut pending, &data);
                    if !text.is_empty() {
                        let _ = app.emit(
                            "terminal-output",
                            TerminalOutput {
                                session_id: thread_id.clone(),
                                data: text,
                            },
                        );
                    }
                }
            }
        }
        let _ = app.emit(
            "terminal-output",
            TerminalOutput {
                session_id: thread_id.clone(),
                data: "\r\n[Connection closed by remote host]\r\n".to_string(),
            },
        );
        let _ = app.emit("terminal-exit", TerminalExit { session_id: thread_id });
    });

    let session = TerminalSession {
        master: None,
        writer,
        child: None,
        telnet: Some(link),
    };
    manager
        .sessions
        .lock()
        .map_err(|_| "Terminal state lock failed".to_string())?
        .insert(session_id.clone(), session);
    Ok(session_id)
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
    if let Some(link) = &session.telnet {
        if let Ok(mut size) = link.size.lock() {
            *size = (cols, rows);
        }
        if link.naws.load(Ordering::SeqCst) {
            link.send_size().map_err(|error| error.to_string())?;
        }
    }
    match &session.master {
        Some(master) => master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| error.to_string()),
        None => Ok(()),
    }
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
        if let Some(link) = &session.telnet {
            if let Ok(stream) = link.stream.lock() {
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
        if let Some(child) = session.child.as_mut() {
            child.kill().map_err(|error| error.to_string())?;
        }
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
