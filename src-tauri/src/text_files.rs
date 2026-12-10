use crate::terminal::{validate_private_key_path, validate_ssh_target};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::{NamedTempFile, tempdir};

const MAX_TEXT_FILE_BYTES: u64 = 4 * 1024 * 1024;

#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    let path = Path::new(&path)
        .canonicalize()
        .map_err(|error| format!("Could not open file: {error}"))?;
    let metadata =
        fs::metadata(&path).map_err(|error| format!("Could not inspect file: {error}"))?;
    if !metadata.is_file() {
        return Err("Choose a regular text file.".to_string());
    }
    if metadata.len() > MAX_TEXT_FILE_BYTES {
        return Err("Text files must be 4 MB or smaller.".to_string());
    }

    let bytes = fs::read(&path).map_err(|error| format!("Could not read file: {error}"))?;
    decode_text(bytes)
}

#[tauri::command]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    validate_content_size(&content)?;
    let path = Path::new(&path);
    let parent = path
        .parent()
        .ok_or_else(|| "Choose a file path with a parent folder.".to_string())?;
    let parent = parent
        .canonicalize()
        .map_err(|error| format!("Could not access the destination folder: {error}"))?;
    let file_name = path
        .file_name()
        .ok_or_else(|| "Choose a valid file name.".to_string())?;
    let destination = parent.join(file_name);
    fs::write(&destination, content).map_err(|error| format!("Could not save file: {error}"))
}

#[tauri::command]
pub fn read_remote_text_file(
    host: String,
    username: String,
    port: u16,
    remote_path: String,
    private_key_path: Option<String>,
) -> Result<String, String> {
    validate_remote_target(&host, &username, port, &remote_path)?;
    let identity_file = validate_private_key_file(private_key_path.as_deref())?;
    let temporary_directory =
        tempdir().map_err(|error| format!("Could not prepare a temporary file: {error}"))?;
    let local_path = temporary_directory.path().join("remote-text-file");
    let batch = format!(
        "get {} {}\n",
        quote_sftp_path(&remote_path)?,
        quote_sftp_path(&local_path.to_string_lossy())?
    );
    run_sftp_batch(&host, &username, port, identity_file, &batch)?;

    let metadata = fs::metadata(&local_path)
        .map_err(|error| format!("Could not inspect the downloaded file: {error}"))?;
    if metadata.len() > MAX_TEXT_FILE_BYTES {
        return Err("Text files must be 4 MB or smaller.".to_string());
    }
    let bytes = fs::read(&local_path)
        .map_err(|error| format!("Could not read the downloaded file: {error}"))?;
    decode_text(bytes)
}

#[tauri::command]
pub fn write_remote_text_file(
    host: String,
    username: String,
    port: u16,
    remote_path: String,
    private_key_path: Option<String>,
    content: String,
) -> Result<(), String> {
    validate_remote_target(&host, &username, port, &remote_path)?;
    let identity_file = validate_private_key_file(private_key_path.as_deref())?;
    validate_content_size(&content)?;

    let mut temporary_file = NamedTempFile::new()
        .map_err(|error| format!("Could not prepare a temporary file: {error}"))?;
    temporary_file
        .write_all(content.as_bytes())
        .map_err(|error| format!("Could not prepare the upload: {error}"))?;

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("System clock error: {error}"))?
        .as_nanos();
    let staged_path = format!(
        "{remote_path}.iridium-tmp-{}-{timestamp}",
        std::process::id()
    );
    let batch = format!(
        "put {} {}\nrename {} {}\n",
        quote_sftp_path(&temporary_file.path().to_string_lossy())?,
        quote_sftp_path(&staged_path)?,
        quote_sftp_path(&staged_path)?,
        quote_sftp_path(&remote_path)?
    );

    if let Err(error) = run_sftp_batch(&host, &username, port, identity_file, &batch) {
        let cleanup_batch = format!("rm {}\n", quote_sftp_path(&staged_path)?);
        if let Err(cleanup_error) =
            run_sftp_batch(&host, &username, port, identity_file, &cleanup_batch)
        {
            return Err(format!(
                "{error}; temporary remote file cleanup also failed: {cleanup_error}"
            ));
        }
        return Err(error);
    }

    Ok(())
}

fn validate_private_key_file(path: Option<&str>) -> Result<Option<&str>, String> {
    let Some(path) = path.filter(|path| !path.trim().is_empty()) else {
        return Ok(None);
    };
    validate_private_key_path(path)?;
    Ok(Some(path))
}

fn validate_remote_target(
    host: &str,
    username: &str,
    port: u16,
    remote_path: &str,
) -> Result<(), String> {
    validate_ssh_target(host, username, port).map_err(str::to_string)?;
    if remote_path.trim().is_empty()
        || remote_path
            .chars()
            .any(|character| character.is_control() || matches!(character, '*' | '?' | '[' | ']'))
    {
        return Err(
            "Enter a valid remote file path without control or wildcard characters.".to_string(),
        );
    }
    Ok(())
}

fn quote_sftp_path(path: &str) -> Result<String, String> {
    if path.chars().any(char::is_control) {
        return Err("File paths cannot contain control characters.".to_string());
    }
    Ok(format!(
        "\"{}\"",
        path.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

fn run_sftp_batch(
    host: &str,
    username: &str,
    port: u16,
    private_key_path: Option<&str>,
    batch: &str,
) -> Result<(), String> {
    let mut command = Command::new("sftp");
    command
        .args([
            "-b",
            "-",
            "-oBatchMode=yes",
            "-oStrictHostKeyChecking=yes",
            "-oConnectTimeout=10",
            "-P",
        ])
        .arg(port.to_string());
    if let Some(identity_file) = private_key_path {
        command
            .arg("-i")
            .arg(identity_file)
            .arg("-oIdentitiesOnly=yes");
    }
    if !username.is_empty() {
        command.args(["-l", username]);
    }
    let mut child = command
        .arg(host)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start OpenSSH SFTP: {error}"))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Could not send the SFTP request.".to_string())?;
    if let Err(error) = stdin.write_all(batch.as_bytes()) {
        drop(stdin);
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("Could not send the SFTP request: {error}"));
    }
    drop(stdin);

    let output = child
        .wait_with_output()
        .map_err(|error| format!("Could not finish the SFTP request: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let message = if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        };
        if message.is_empty() {
            return Err(format!(
                "OpenSSH SFTP exited with status {}.",
                output.status
            ));
        }
        return Err(format!("OpenSSH SFTP failed: {message}"));
    }
    Ok(())
}

fn validate_content_size(content: &str) -> Result<(), String> {
    if content.len() as u64 > MAX_TEXT_FILE_BYTES {
        return Err("Text files must be 4 MB or smaller.".to_string());
    }
    Ok(())
}

fn decode_text(bytes: Vec<u8>) -> Result<String, String> {
    if bytes.contains(&0) {
        return Err("This file looks like binary data, not a text file.".to_string());
    }
    String::from_utf8(bytes).map_err(|_| "This file is not valid UTF-8 text.".to_string())
}

#[cfg(test)]
mod tests {
    use super::{
        decode_text, quote_sftp_path, read_text_file, validate_private_key_file,
        validate_remote_target, write_text_file,
    };
    use std::fs;

    #[test]
    fn remote_file_paths_reject_controls_and_wildcards() {
        assert!(validate_remote_target("host.example", "user", 22, "/tmp/file.txt").is_ok());
        assert!(validate_remote_target("host.example", "user", 22, "/tmp/*.txt").is_err());
        assert!(validate_remote_target("host.example", "user", 22, "/tmp/file\nput").is_err());
    }

    #[test]
    fn sftp_paths_are_quoted_and_escaped() {
        assert_eq!(
            quote_sftp_path(r#"C:\Users\me\file "one".txt"#).unwrap(),
            r#""C:\\Users\\me\\file \"one\".txt""#
        );
    }

    #[test]
    fn private_key_selection_must_resolve_to_a_file() {
        let directory = tempfile::tempdir().unwrap();
        let key_path = directory.path().join("id_ed25519");
        fs::write(&key_path, "placeholder key").unwrap();

        assert!(validate_private_key_file(Some(key_path.to_str().unwrap())).is_ok());
        assert!(validate_private_key_file(Some(directory.path().to_str().unwrap())).is_err());
        assert!(validate_private_key_file(Some("bad\npath")).is_err());
    }

    #[test]
    fn text_decoder_rejects_binary_and_invalid_utf8() {
        assert!(decode_text(vec![b'a', 0, b'b']).is_err());
        assert!(decode_text(vec![0xff, 0xfe]).is_err());
        assert_eq!(decode_text(b"hello".to_vec()).unwrap(), "hello");
    }

    #[test]
    fn local_text_files_can_be_read_and_saved() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.toml");
        fs::write(&path, "theme = 'dark'\n").unwrap();

        assert_eq!(
            read_text_file(path.to_string_lossy().to_string()).unwrap(),
            "theme = 'dark'\n"
        );
        write_text_file(
            path.to_string_lossy().to_string(),
            "theme = 'light'\n".to_string(),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "theme = 'light'\n");
    }

    #[test]
    fn local_reader_rejects_directories() {
        let directory = tempfile::tempdir().unwrap();
        assert!(read_text_file(directory.path().to_string_lossy().to_string()).is_err());
    }
}
