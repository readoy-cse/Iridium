//! Native SFTP client (russh + russh-sftp).
//!
//! Sessions are kept in `SftpManager` and addressed by an opaque id. Host keys are verified against
//! `~/.ssh/known_hosts`; an unknown host is only trusted after the user confirms its fingerprint.
//! Passwords come from the OS credential store or are typed for this session only; nothing secret
//! is persisted by this module.

use crate::{
    credentials,
    terminal::{validate_private_key_path, validate_ssh_target},
};
use russh::{
    client::{self, Handle, KeyboardInteractiveAuthResponse},
    keys::{
        self, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate,
        agent::{
            AgentIdentity,
            client::{AgentClient, AgentStream},
        },
    },
};
use russh_sftp::client::SftpSession;
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant, UNIX_EPOCH},
};
use tauri::{State, ipc::Channel};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use zeroize::Zeroizing;

const CHUNK: usize = 128 * 1024;
const MAX_LISTING: usize = 50_000;

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

struct Connection {
    sftp: SftpSession,
    // Kept so the SSH connection stays alive; dropped on disconnect.
    handle: Handle<ClientHandler>,
}

#[derive(Default)]
pub struct SftpManager {
    sessions: Mutex<HashMap<String, Arc<Connection>>>,
    transfers: Mutex<HashMap<String, Arc<AtomicBool>>>,
    counter: AtomicU64,
}

impl SftpManager {
    fn session(&self, id: &str) -> Result<Arc<Connection>, String> {
        self.sessions
            .lock()
            .map_err(|_| "SFTP state is unavailable.".to_string())?
            .get(id)
            .cloned()
            .ok_or_else(|| "The SFTP connection was closed. Connect again.".to_string())
    }
}

// ---------------------------------------------------------------------------------------------
// Host key verification
// ---------------------------------------------------------------------------------------------

struct ClientHandler {
    host: String,
    port: u16,
    trust_new_host: bool,
    /// Fingerprint of an unknown host key that the user still has to approve.
    unknown_fingerprint: Arc<Mutex<Option<String>>>,
    /// Set when the stored key for this host differs from the one the server presented.
    key_changed: Arc<AtomicBool>,
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let key = server_public_key.public_key();
        match keys::check_known_hosts(&self.host, self.port, &key) {
            Ok(true) => Ok(true),
            Ok(false) => {
                if self.trust_new_host {
                    // Failing to record the key must not silently downgrade to "trusted forever".
                    keys::known_hosts::learn_known_hosts(&self.host, self.port, &key)
                        .map(|()| true)
                        .map_err(|_| russh::Error::UnknownKey)
                } else {
                    let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
                    if let Ok(mut slot) = self.unknown_fingerprint.lock() {
                        *slot = Some(fingerprint);
                    }
                    Ok(false)
                }
            }
            Err(keys::Error::KeyChanged { .. }) => {
                self.key_changed.store(true, Ordering::SeqCst);
                Ok(false)
            }
            Err(_) => Err(russh::Error::UnknownKey),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Connect / disconnect
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    session_id: String,
    home: String,
}

/// Errors starting with these prefixes are handled by the UI (it asks the user and retries).
const NEED_HOST_TRUST: &str = "HOST_KEY_UNKNOWN:";
const NEED_PASSWORD: &str = "PASSWORD_REQUIRED";
const NEED_PASSPHRASE: &str = "PASSPHRASE_REQUIRED";

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sftp_connect(
    host: String,
    username: String,
    port: u16,
    host_id: String,
    auth_method: String,
    private_key_path: Option<String>,
    password: Option<String>,
    passphrase: Option<String>,
    trust_new_host: bool,
    manager: State<'_, SftpManager>,
) -> Result<ConnectResult, String> {
    let password = password
        .filter(|value| !value.is_empty())
        .map(Zeroizing::new);
    let passphrase = passphrase
        .filter(|value| !value.is_empty())
        .map(Zeroizing::new);
    validate_ssh_target(&host, &username, port).map_err(str::to_string)?;
    if username.is_empty() {
        return Err("This host has no username. Edit the host and add one.".to_string());
    }
    if !matches!(auth_method.as_str(), "agent" | "password" | "privateKey") {
        return Err("Choose a supported SSH authentication method.".to_string());
    }

    let unknown_fingerprint = Arc::new(Mutex::new(None));
    let key_changed = Arc::new(AtomicBool::new(false));
    let handler = ClientHandler {
        host: host.clone(),
        port,
        trust_new_host,
        unknown_fingerprint: unknown_fingerprint.clone(),
        key_changed: key_changed.clone(),
    };
    let config = Arc::new(client::Config {
        inactivity_timeout: Some(Duration::from_secs(3600)),
        keepalive_interval: Some(Duration::from_secs(30)),
        ..Default::default()
    });

    let connected = tokio::time::timeout(
        Duration::from_secs(15),
        client::connect(config, (host.as_str(), port), handler),
    )
    .await;
    let mut handle = match connected {
        Err(_) => return Err(format!("Timed out connecting to {host}:{port}.")),
        Ok(Ok(handle)) => handle,
        Ok(Err(error)) => {
            if key_changed.load(Ordering::SeqCst) {
                return Err(format!(
                    "WARNING: the host key for {host} changed. This could be a man-in-the-middle attack. \
                     If the server was reinstalled, remove its old line from ~/.ssh/known_hosts and retry."
                ));
            }
            let pending = unknown_fingerprint
                .lock()
                .ok()
                .and_then(|slot| slot.clone());
            if let Some(fingerprint) = pending {
                return Err(format!("{NEED_HOST_TRUST}{fingerprint}"));
            }
            return Err(format!("Could not connect to {host}:{port}: {error}"));
        }
    };

    authenticate(
        &mut handle,
        &username,
        &host_id,
        &auth_method,
        private_key_path.as_deref(),
        password.as_deref().map(String::as_str),
        passphrase.as_deref().map(String::as_str),
    )
    .await?;

    let channel = handle
        .channel_open_session()
        .await
        .map_err(|error| format!("Could not open an SSH channel: {error}"))?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(|error| format!("The server refused the SFTP subsystem: {error}"))?;
    let sftp = SftpSession::new(channel.into_stream())
        .await
        .map_err(|error| format!("Could not start SFTP: {error}"))?;
    let home = sftp
        .canonicalize(".")
        .await
        .map(|path| path.to_string())
        .unwrap_or_else(|_| "/".to_string());

    let session_id = format!(
        "sftp-{}",
        manager.counter.fetch_add(1, Ordering::SeqCst) + 1
    );
    manager
        .sessions
        .lock()
        .map_err(|_| "SFTP state is unavailable.".to_string())?
        .insert(session_id.clone(), Arc::new(Connection { sftp, handle }));
    Ok(ConnectResult { session_id, home })
}

async fn authenticate(
    handle: &mut Handle<ClientHandler>,
    username: &str,
    host_id: &str,
    auth_method: &str,
    private_key_path: Option<&str>,
    typed_password: Option<&str>,
    passphrase: Option<&str>,
) -> Result<(), String> {
    let failed = || "The server rejected the credentials.".to_string();
    match auth_method {
        "password" => {
            let saved = if typed_password.is_none() {
                credentials::get_ssh_password(host_id)?.map(Zeroizing::new)
            } else {
                None
            };
            let password = typed_password
                .or(saved.as_deref().map(String::as_str))
                .ok_or_else(|| NEED_PASSWORD.to_string())?;
            let result = handle
                .authenticate_password(username, password)
                .await
                .map_err(|error| format!("Authentication error: {error}"))?;
            if result.success() {
                return Ok(());
            }
            // Many servers only offer keyboard-interactive for passwords.
            let mut response = handle
                .authenticate_keyboard_interactive_start(username, None)
                .await
                .map_err(|error| format!("Authentication error: {error}"))?;
            for _ in 0..4 {
                match response {
                    KeyboardInteractiveAuthResponse::Success => return Ok(()),
                    KeyboardInteractiveAuthResponse::Failure { .. } => break,
                    KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                        let answers = prompts.iter().map(|_| password.to_string()).collect();
                        response = handle
                            .authenticate_keyboard_interactive_respond(answers)
                            .await
                            .map_err(|error| format!("Authentication error: {error}"))?;
                    }
                }
            }
            Err("The server rejected the password.".to_string())
        }
        "privateKey" => {
            let path = private_key_path
                .filter(|path| !path.trim().is_empty())
                .ok_or_else(|| "Choose a private key file for this connection.".to_string())?;
            validate_private_key_path(path)?;
            let key = load_key(Path::new(path), passphrase)?;
            if try_key(handle, username, key).await? {
                Ok(())
            } else {
                Err("The server rejected this private key.".to_string())
            }
        }
        _ => {
            // SSH agent first, then unencrypted default keys in ~/.ssh.
            if try_agent(handle, username).await {
                return Ok(());
            }
            if let Some(home) = home_dir() {
                for name in ["id_ed25519", "id_ecdsa", "id_rsa"] {
                    let path = home.join(".ssh").join(name);
                    if !path.is_file() {
                        continue;
                    }
                    // Encrypted default keys cannot be used without a passphrase; skip them.
                    if let Ok(key) = load_key(&path, passphrase) {
                        if try_key(handle, username, key).await? {
                            return Ok(());
                        }
                    }
                }
            }
            Err(format!(
                "{} No SSH agent identity or unencrypted default key (~/.ssh/id_ed25519, id_ecdsa, id_rsa) was accepted. \
                 Start ssh-agent, or choose a private key file or password for this host.",
                failed()
            ))
        }
    }
}

fn load_key(path: &Path, passphrase: Option<&str>) -> Result<keys::PrivateKey, String> {
    keys::load_secret_key(path, passphrase).map_err(|error| match error {
        keys::Error::KeyIsEncrypted if passphrase.is_none() => NEED_PASSPHRASE.to_string(),
        keys::Error::KeyIsEncrypted => "The key passphrase is wrong.".to_string(),
        other => format!("Could not read the private key: {other}"),
    })
}

async fn try_key(
    handle: &mut Handle<ClientHandler>,
    username: &str,
    key: keys::PrivateKey,
) -> Result<bool, String> {
    let hash = handle
        .best_supported_rsa_hash()
        .await
        .ok()
        .flatten()
        .flatten();
    let result = handle
        .authenticate_publickey(username, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
        .await
        .map_err(|error| format!("Authentication error: {error}"))?;
    Ok(result.success())
}

async fn connect_agent() -> Option<AgentClient<Box<dyn AgentStream + Send + Unpin>>> {
    #[cfg(windows)]
    {
        if let Ok(client) = AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
            return Some(client.dynamic());
        }
        if let Ok(client) = AgentClient::connect_pageant().await {
            return Some(client.dynamic());
        }
        None
    }
    #[cfg(unix)]
    {
        AgentClient::connect_env()
            .await
            .ok()
            .map(|client| client.dynamic())
    }
}

async fn try_agent(handle: &mut Handle<ClientHandler>, username: &str) -> bool {
    let Some(mut agent) = connect_agent().await else {
        return false;
    };
    let Ok(identities) = agent.request_identities().await else {
        return false;
    };
    let hash = handle
        .best_supported_rsa_hash()
        .await
        .ok()
        .flatten()
        .flatten();
    for identity in identities {
        if let AgentIdentity::PublicKey { key, .. } = identity {
            if let Ok(result) = handle
                .authenticate_publickey_with(username, key, hash, &mut agent)
                .await
            {
                if result.success() {
                    return true;
                }
            }
        }
    }
    false
}

#[tauri::command]
pub async fn sftp_disconnect(
    session_id: String,
    manager: State<'_, SftpManager>,
) -> Result<(), String> {
    let connection = manager
        .sessions
        .lock()
        .map_err(|_| "SFTP state is unavailable.".to_string())?
        .remove(&session_id);
    if let Some(connection) = connection {
        let _ = connection.sftp.close().await;
        let _ = connection
            .handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
    }
    Ok(())
}

/// Picks the distribution id out of an os-release file ("ID=ubuntu" -> "ubuntu").
fn parse_os_release(text: &str) -> Option<String> {
    let value = |key: &str| {
        text.lines().find_map(|line| {
            line.strip_prefix(key)
                .and_then(|rest| rest.strip_prefix('='))
                .map(|rest| rest.trim().trim_matches('"').trim_matches('\'').to_ascii_lowercase())
        })
    };
    let id = value("ID").filter(|id| !id.is_empty())?;
    // Derivatives (e.g. ID=pop, ID_LIKE="ubuntu debian") keep their own id; the UI falls back to a generic icon.
    Some(id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(32).collect())
}

/// Connects the same way SFTP does (agent/key/saved password, known_hosts), reads the
/// operating system name from the server and disconnects. Used for the host icons.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn detect_host_os(
    host: String,
    username: String,
    port: u16,
    host_id: String,
    auth_method: String,
    private_key_path: Option<String>,
    manager: State<'_, SftpManager>,
) -> Result<String, String> {
    let connected = sftp_connect(
        host, username, port, host_id, auth_method, private_key_path, None, None, false, manager.clone(),
    )
    .await?;
    let result = async {
        let connection = manager.session(&connected.session_id)?;
        if let Ok(bytes) = connection.sftp.read("/etc/os-release").await {
            if let Some(id) = parse_os_release(&String::from_utf8_lossy(&bytes[..bytes.len().min(8192)])) {
                return Ok(id);
            }
        }
        if connection.sftp.metadata("/System/Library/CoreServices/SystemVersion.plist").await.is_ok() {
            return Ok("macos".to_string());
        }
        if connection.sftp.metadata("/etc/freebsd-version").await.is_ok() {
            return Ok("freebsd".to_string());
        }
        Ok("linux".to_string())
    }
    .await;
    let _ = sftp_disconnect(connected.session_id, manager).await;
    result
}

// ---------------------------------------------------------------------------------------------
// Listings
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    name: String,
    path: String,
    is_dir: bool,
    is_symlink: bool,
    size: u64,
    /// Seconds since the Unix epoch.
    modified: Option<u64>,
    permissions: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    path: String,
    parent: Option<String>,
    entries: Vec<FileEntry>,
}

fn sort_entries(entries: &mut [FileEntry]) {
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

fn check_remote_path(path: &str) -> Result<(), String> {
    if path.is_empty() || path.chars().any(char::is_control) {
        return Err("Enter a valid remote path.".to_string());
    }
    Ok(())
}

fn remote_parent(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.rfind('/') {
        Some(0) => Some("/".to_string()),
        Some(index) => Some(trimmed[..index].to_string()),
        None => None,
    }
}

fn remote_join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

fn permission_string(mode: u32, is_dir: bool, is_symlink: bool) -> String {
    let kind = if is_symlink {
        'l'
    } else if is_dir {
        'd'
    } else {
        '-'
    };
    let mut out = String::with_capacity(10);
    out.push(kind);
    for shift in [6, 3, 0] {
        let bits = (mode >> shift) & 0o7;
        out.push(if bits & 4 != 0 { 'r' } else { '-' });
        out.push(if bits & 2 != 0 { 'w' } else { '-' });
        out.push(if bits & 1 != 0 { 'x' } else { '-' });
    }
    out
}

#[tauri::command]
pub async fn sftp_list(
    session_id: String,
    path: String,
    manager: State<'_, SftpManager>,
) -> Result<Listing, String> {
    check_remote_path(&path)?;
    let connection = manager.session(&session_id)?;
    let sftp = &connection.sftp;
    let resolved = sftp
        .canonicalize(path.as_str())
        .await
        .map(|value| value.to_string())
        .unwrap_or(path);
    let reader = sftp
        .read_dir(resolved.as_str())
        .await
        .map_err(|error| format!("Could not open {resolved}: {error}"))?;

    let mut entries = Vec::new();
    for item in reader.take(MAX_LISTING) {
        let name = item.file_name().to_string();
        let full = remote_join(&resolved, &name);
        let metadata = item.metadata();
        let is_symlink = metadata.is_symlink();
        let mut is_dir = metadata.is_dir();
        let mut size = metadata.len();
        if is_symlink {
            // Follow links so a linked folder opens like a folder; broken links stay files.
            if let Ok(target) = sftp.metadata(full.as_str()).await {
                is_dir = target.is_dir();
                size = target.len();
            }
        }
        entries.push(FileEntry {
            name,
            path: full,
            is_dir,
            is_symlink,
            size,
            modified: metadata.mtime.map(u64::from),
            permissions: metadata
                .permissions
                .map(|mode| permission_string(mode, is_dir, is_symlink)),
        });
    }
    sort_entries(&mut entries);
    Ok(Listing {
        parent: remote_parent(&resolved),
        path: resolved,
        entries,
    })
}

const MAX_REMOTE_TEXT_BYTES: u64 = 4 * 1024 * 1024;

#[tauri::command]
pub async fn sftp_read_text(
    session_id: String,
    remote_path: String,
    manager: State<'_, SftpManager>,
) -> Result<String, String> {
    check_remote_path(&remote_path)?;
    let connection = manager.session(&session_id)?;
    let bytes = connection
        .sftp
        .read(remote_path.as_str())
        .await
        .map_err(|error| format!("Could not read remote text file: {error}"))?;
    if bytes.len() as u64 > MAX_REMOTE_TEXT_BYTES {
        return Err("Text files must be 4 MB or smaller.".to_string());
    }
    if bytes.contains(&0) {
        return Err("This file contains binary data and cannot be edited as text.".to_string());
    }
    String::from_utf8(bytes).map_err(|_| "This file is not valid UTF-8 text.".to_string())
}

#[tauri::command]
pub async fn sftp_write_text(
    session_id: String,
    remote_path: String,
    content: String,
    manager: State<'_, SftpManager>,
) -> Result<(), String> {
    check_remote_path(&remote_path)?;
    let bytes = content.as_bytes();
    if bytes.len() as u64 > MAX_REMOTE_TEXT_BYTES {
        return Err("Text files must be 4 MB or smaller.".to_string());
    }
    if content.contains('\0') {
        return Err("Binary NUL characters cannot be saved as text.".to_string());
    }
    let connection = manager.session(&session_id)?;
    connection
        .sftp
        .write(remote_path.as_str(), bytes)
        .await
        .map_err(|error| format!("Could not save remote text file: {error}"))
}

#[tauri::command]
pub async fn sftp_mkdir(
    session_id: String,
    path: String,
    manager: State<'_, SftpManager>,
) -> Result<(), String> {
    check_remote_path(&path)?;
    manager
        .session(&session_id)?
        .sftp
        .create_dir(path.as_str())
        .await
        .map_err(|error| format!("Could not create the folder: {error}"))
}

#[tauri::command]
pub async fn sftp_rename(
    session_id: String,
    from: String,
    to: String,
    manager: State<'_, SftpManager>,
) -> Result<(), String> {
    check_remote_path(&from)?;
    check_remote_path(&to)?;
    manager
        .session(&session_id)?
        .sftp
        .rename(from.as_str(), to.as_str())
        .await
        .map_err(|error| format!("Could not rename: {error}"))
}

#[tauri::command]
pub async fn sftp_delete(
    session_id: String,
    path: String,
    is_dir: bool,
    manager: State<'_, SftpManager>,
) -> Result<(), String> {
    check_remote_path(&path)?;
    if path.trim_end_matches('/').is_empty() {
        return Err("Refusing to delete the remote root folder.".to_string());
    }
    let connection = manager.session(&session_id)?;
    let sftp = &connection.sftp;
    if !is_dir {
        return sftp
            .remove_file(path.as_str())
            .await
            .map_err(|error| format!("Could not delete the file: {error}"));
    }
    // Depth-first removal without recursion: collect directories, delete files as we go.
    let mut directories = vec![path.clone()];
    let mut stack = vec![path];
    while let Some(dir) = stack.pop() {
        let reader = sftp
            .read_dir(dir.as_str())
            .await
            .map_err(|error| format!("Could not read {dir}: {error}"))?;
        for item in reader {
            let full = remote_join(&dir, &item.file_name());
            // Links are removed as files and never followed.
            if item.file_type().is_dir() {
                directories.push(full.clone());
                stack.push(full);
            } else {
                sftp.remove_file(full.as_str())
                    .await
                    .map_err(|error| format!("Could not delete {full}: {error}"))?;
            }
        }
    }
    for dir in directories.into_iter().rev() {
        sftp.remove_dir(dir.as_str())
            .await
            .map_err(|error| format!("Could not delete {dir}: {error}"))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Local filesystem (for the left pane)
// ---------------------------------------------------------------------------------------------

fn home_dir() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|path| path.is_dir())
}

fn local_parent(path: &Path) -> Option<String> {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => {
            Some(parent.to_string_lossy().into_owned())
        }
        // A drive root (C:\) goes up to the drive list on Windows.
        _ if cfg!(windows) && path.parent().is_some() => Some(String::new()),
        _ => None,
    }
}

#[tauri::command]
pub fn sftp_local_list(path: String) -> Result<Listing, String> {
    if path.is_empty() && cfg!(windows) {
        // Empty path on Windows: list drive letters.
        let mut entries = Vec::new();
        for letter in b'A'..=b'Z' {
            let root = format!("{}:\\", letter as char);
            if Path::new(&root).exists() {
                entries.push(FileEntry {
                    name: root.clone(),
                    path: root,
                    is_dir: true,
                    is_symlink: false,
                    size: 0,
                    modified: None,
                    permissions: None,
                });
            }
        }
        return Ok(Listing {
            path: String::new(),
            parent: None,
            entries,
        });
    }
    let base = if path.is_empty() || path == "~" {
        home_dir().ok_or_else(|| "Could not find your home folder.".to_string())?
    } else {
        PathBuf::from(&path)
    };
    let base = base
        .canonicalize()
        .map_err(|error| format!("Could not open folder: {error}"))?;
    let base = strip_verbatim(base);
    let reader =
        std::fs::read_dir(&base).map_err(|error| format!("Could not open folder: {error}"))?;
    let mut entries = Vec::new();
    for item in reader.flatten().take(MAX_LISTING) {
        let entry_path = item.path();
        let link = std::fs::symlink_metadata(&entry_path).ok();
        let metadata = std::fs::metadata(&entry_path).ok();
        let is_dir = metadata.as_ref().is_some_and(|m| m.is_dir());
        entries.push(FileEntry {
            name: item.file_name().to_string_lossy().into_owned(),
            path: entry_path.to_string_lossy().into_owned(),
            is_dir,
            is_symlink: link.as_ref().is_some_and(|m| m.file_type().is_symlink()),
            size: metadata
                .as_ref()
                .map_or(0, |m| if m.is_dir() { 0 } else { m.len() }),
            modified: metadata
                .and_then(|m| m.modified().ok())
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs()),
            permissions: None,
        });
    }
    sort_entries(&mut entries);
    Ok(Listing {
        parent: local_parent(&base),
        path: base.to_string_lossy().into_owned(),
        entries,
    })
}

/// `canonicalize` returns `\\?\C:\...` on Windows; show the normal form.
fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path,
    }
}

#[tauri::command]
pub fn sftp_local_mkdir(path: String) -> Result<(), String> {
    std::fs::create_dir(&path).map_err(|error| format!("Could not create the folder: {error}"))
}

#[tauri::command]
pub fn sftp_local_rename(from: String, to: String) -> Result<(), String> {
    std::fs::rename(&from, &to).map_err(|error| format!("Could not rename: {error}"))
}

#[tauri::command]
pub fn sftp_local_delete(path: String, is_dir: bool) -> Result<(), String> {
    let target = Path::new(&path);
    if target.parent().is_none() {
        return Err("Refusing to delete a drive or root folder.".to_string());
    }
    let result = if is_dir {
        std::fs::remove_dir_all(target)
    } else {
        std::fs::remove_file(target)
    };
    result.map_err(|error| format!("Could not delete: {error}"))
}

// ---------------------------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TransferEvent {
    #[serde(rename_all = "camelCase")]
    Progress {
        bytes_done: u64,
        bytes_total: u64,
        files_done: u64,
        files_total: u64,
        current: String,
    },
}

struct Plan {
    /// (local path, remote path, size)
    files: Vec<(PathBuf, String, u64)>,
    /// Directories to create on the destination, parents first.
    directories: Vec<(PathBuf, String)>,
}

struct Progress<'a> {
    channel: &'a Channel<TransferEvent>,
    cancel: &'a AtomicBool,
    bytes_done: u64,
    bytes_total: u64,
    files_done: u64,
    files_total: u64,
    last_sent: Instant,
}

impl Progress<'_> {
    fn send(&mut self, current: &str, force: bool) {
        if !force && self.last_sent.elapsed() < Duration::from_millis(80) {
            return;
        }
        self.last_sent = Instant::now();
        let _ = self.channel.send(TransferEvent::Progress {
            bytes_done: self.bytes_done,
            bytes_total: self.bytes_total,
            files_done: self.files_done,
            files_total: self.files_total,
            current: current.to_string(),
        });
    }

    fn check_cancel(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::SeqCst) {
            Err("Transfer cancelled.".to_string())
        } else {
            Ok(())
        }
    }
}

fn file_name_of(path: &str) -> String {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
        .to_string()
}

fn plan_upload(local: &Path, remote: &str) -> Result<Plan, String> {
    let mut plan = Plan {
        files: Vec::new(),
        directories: Vec::new(),
    };
    let mut stack = vec![(local.to_path_buf(), remote.to_string())];
    while let Some((path, dest)) = stack.pop() {
        let metadata = std::fs::metadata(&path)
            .map_err(|error| format!("Could not read {}: {error}", path.display()))?;
        if metadata.is_dir() {
            plan.directories.push((path.clone(), dest.clone()));
            let reader = std::fs::read_dir(&path)
                .map_err(|error| format!("Could not read {}: {error}", path.display()))?;
            for item in reader.flatten() {
                stack.push((
                    item.path(),
                    remote_join(&dest, &item.file_name().to_string_lossy()),
                ));
            }
        } else {
            plan.files.push((path, dest, metadata.len()));
        }
    }
    // Stack order visits parents before children, which is what directory creation needs.
    Ok(plan)
}

async fn plan_download(sftp: &SftpSession, remote: &str, local: &Path) -> Result<Plan, String> {
    let mut plan = Plan {
        files: Vec::new(),
        directories: Vec::new(),
    };
    let mut stack = vec![(remote.to_string(), local.to_path_buf())];
    while let Some((path, dest)) = stack.pop() {
        let metadata = sftp
            .metadata(path.as_str())
            .await
            .map_err(|error| format!("Could not read {path}: {error}"))?;
        if metadata.is_dir() {
            plan.directories.push((dest.clone(), path.clone()));
            let reader = sftp
                .read_dir(path.as_str())
                .await
                .map_err(|error| format!("Could not read {path}: {error}"))?;
            for item in reader {
                let name = item.file_name().to_string();
                if name.contains(['/', '\\']) || name.chars().any(char::is_control) {
                    continue; // never let a hostile server write outside the destination
                }
                stack.push((remote_join(&path, &name), dest.join(&name)));
            }
        } else {
            plan.files.push((dest, path, metadata.len()));
        }
    }
    Ok(plan)
}

#[tauri::command]
pub async fn sftp_upload(
    session_id: String,
    transfer_id: String,
    local_paths: Vec<String>,
    remote_dir: String,
    on_event: Channel<TransferEvent>,
    manager: State<'_, SftpManager>,
) -> Result<(), String> {
    check_remote_path(&remote_dir)?;
    let connection = manager.session(&session_id)?;
    let cancel = register_transfer(&manager, &transfer_id)?;
    let result = async {
        let mut plan = Plan {
            files: Vec::new(),
            directories: Vec::new(),
        };
        for local in &local_paths {
            let local = PathBuf::from(local);
            let name = local
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .ok_or_else(|| "Choose a file or folder to upload.".to_string())?;
            let part = plan_upload(&local, &remote_join(&remote_dir, &name))?;
            plan.files.extend(part.files);
            plan.directories.extend(part.directories);
        }
        let mut progress = new_progress(&on_event, &cancel, &plan);
        for (_, remote) in &plan.directories {
            progress.check_cancel()?;
            // Existing folders are fine; real failures surface when a file is written into them.
            let _ = connection.sftp.create_dir(remote.as_str()).await;
        }
        for (local, remote, size) in &plan.files {
            progress.check_cancel()?;
            let name = file_name_of(remote);
            progress.send(&name, true);
            let mut source = tokio::fs::File::open(local)
                .await
                .map_err(|error| format!("Could not open {}: {error}", local.display()))?;
            let mut target = connection
                .sftp
                .create(remote.as_str())
                .await
                .map_err(|error| format!("Could not create {remote}: {error}"))?;
            let mut buffer = vec![0u8; CHUNK];
            loop {
                progress.check_cancel()?;
                let read = source
                    .read(&mut buffer)
                    .await
                    .map_err(|error| format!("Could not read {}: {error}", local.display()))?;
                if read == 0 {
                    break;
                }
                target
                    .write_all(&buffer[..read])
                    .await
                    .map_err(|error| format!("Upload to {remote} failed: {error}"))?;
                progress.bytes_done += read as u64;
                progress.send(&name, false);
            }
            target
                .shutdown()
                .await
                .map_err(|error| format!("Could not finish {remote}: {error}"))?;
            let _ = size;
            progress.files_done += 1;
        }
        progress.send("", true);
        Ok(())
    }
    .await;
    finish_transfer(&manager, &transfer_id);
    result
}

#[tauri::command]
pub async fn sftp_download(
    session_id: String,
    transfer_id: String,
    remote_paths: Vec<String>,
    local_dir: String,
    on_event: Channel<TransferEvent>,
    manager: State<'_, SftpManager>,
) -> Result<(), String> {
    if local_dir.is_empty() || !Path::new(&local_dir).is_dir() {
        return Err("Choose a local folder to download into.".to_string());
    }
    let connection = manager.session(&session_id)?;
    let cancel = register_transfer(&manager, &transfer_id)?;
    let result = async {
        let mut plan = Plan {
            files: Vec::new(),
            directories: Vec::new(),
        };
        for remote in &remote_paths {
            check_remote_path(remote)?;
            let name = file_name_of(remote);
            if name.is_empty() || name == ".." || name == "." {
                return Err("Choose a file or folder to download.".to_string());
            }
            let part =
                plan_download(&connection.sftp, remote, &Path::new(&local_dir).join(&name)).await?;
            plan.files.extend(part.files);
            plan.directories.extend(part.directories);
        }
        let mut progress = new_progress(&on_event, &cancel, &plan);
        for (local, _) in &plan.directories {
            progress.check_cancel()?;
            std::fs::create_dir_all(local)
                .map_err(|error| format!("Could not create {}: {error}", local.display()))?;
        }
        for (local, remote, _) in &plan.files {
            progress.check_cancel()?;
            let name = file_name_of(remote);
            progress.send(&name, true);
            let mut source = connection
                .sftp
                .open(remote.as_str())
                .await
                .map_err(|error| format!("Could not open {remote}: {error}"))?;
            let mut target = tokio::fs::File::create(local)
                .await
                .map_err(|error| format!("Could not create {}: {error}", local.display()))?;
            let mut buffer = vec![0u8; CHUNK];
            loop {
                progress.check_cancel()?;
                let read = source
                    .read(&mut buffer)
                    .await
                    .map_err(|error| format!("Download of {remote} failed: {error}"))?;
                if read == 0 {
                    break;
                }
                target
                    .write_all(&buffer[..read])
                    .await
                    .map_err(|error| format!("Could not write {}: {error}", local.display()))?;
                progress.bytes_done += read as u64;
                progress.send(&name, false);
            }
            target
                .flush()
                .await
                .map_err(|error| format!("Could not write {}: {error}", local.display()))?;
            progress.files_done += 1;
        }
        progress.send("", true);
        Ok(())
    }
    .await;
    finish_transfer(&manager, &transfer_id);
    result
}

fn new_progress<'a>(
    channel: &'a Channel<TransferEvent>,
    cancel: &'a AtomicBool,
    plan: &Plan,
) -> Progress<'a> {
    Progress {
        channel,
        cancel,
        bytes_done: 0,
        bytes_total: plan.files.iter().map(|(_, _, size)| *size).sum(),
        files_done: 0,
        files_total: plan.files.len() as u64,
        last_sent: Instant::now() - Duration::from_secs(1),
    }
}

fn register_transfer(manager: &SftpManager, id: &str) -> Result<Arc<AtomicBool>, String> {
    let flag = Arc::new(AtomicBool::new(false));
    manager
        .transfers
        .lock()
        .map_err(|_| "SFTP state is unavailable.".to_string())?
        .insert(id.to_string(), flag.clone());
    Ok(flag)
}

fn finish_transfer(manager: &SftpManager, id: &str) {
    if let Ok(mut transfers) = manager.transfers.lock() {
        transfers.remove(id);
    }
}

#[tauri::command]
pub fn sftp_cancel_transfer(transfer_id: String, manager: State<'_, SftpManager>) {
    if let Ok(transfers) = manager.transfers.lock() {
        if let Some(flag) = transfers.get(&transfer_id) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn os_release_id_is_parsed() {
        assert_eq!(parse_os_release("NAME=\"Ubuntu\"\nID=ubuntu\nID_LIKE=debian\n"), Some("ubuntu".to_string()));
        assert_eq!(parse_os_release("NAME=\"CentOS Linux\"\nID=\"centos\"\n"), Some("centos".to_string()));
        assert_eq!(parse_os_release("PRETTY_NAME=x\n"), None);
    }

    #[test]
    fn remote_parent_walks_up_to_root() {
        assert_eq!(remote_parent("/home/me/docs"), Some("/home/me".to_string()));
        assert_eq!(remote_parent("/home"), Some("/".to_string()));
        assert_eq!(remote_parent("/"), None);
        assert_eq!(remote_parent("/home/me/"), Some("/home".to_string()));
    }

    #[test]
    fn remote_join_avoids_double_slash() {
        assert_eq!(remote_join("/", "a"), "/a");
        assert_eq!(remote_join("/home/me", "a"), "/home/me/a");
        assert_eq!(remote_join("/home/me/", "a"), "/home/me/a");
    }

    #[test]
    fn permission_strings_match_ls_style() {
        assert_eq!(permission_string(0o755, true, false), "drwxr-xr-x");
        assert_eq!(permission_string(0o644, false, false), "-rw-r--r--");
        assert_eq!(permission_string(0o777, false, true), "lrwxrwxrwx");
    }

    #[test]
    fn remote_paths_reject_control_characters() {
        assert!(check_remote_path("/tmp/file").is_ok());
        assert!(check_remote_path("").is_err());
        assert!(check_remote_path("/tmp/a\nb").is_err());
    }

    #[test]
    fn file_names_are_taken_from_either_separator() {
        assert_eq!(file_name_of("/a/b/c.txt"), "c.txt");
        assert_eq!(file_name_of(r"C:\a\b\"), "b");
    }

    #[test]
    fn upload_plan_lists_files_and_folders() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"hello").unwrap();
        std::fs::write(dir.path().join("sub").join("b.txt"), b"hi").unwrap();
        let plan = plan_upload(dir.path(), "/remote/root").unwrap();
        assert_eq!(plan.directories.len(), 2);
        assert_eq!(plan.directories[0].1, "/remote/root");
        let mut files: Vec<_> = plan.files.iter().map(|f| (f.1.clone(), f.2)).collect();
        files.sort();
        assert_eq!(
            files,
            vec![
                ("/remote/root/a.txt".to_string(), 5),
                ("/remote/root/sub/b.txt".to_string(), 2)
            ]
        );
    }

    #[test]
    fn local_listing_sorts_folders_first() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("b.txt"), b"x").unwrap();
        std::fs::create_dir(dir.path().join("zdir")).unwrap();
        let listing = sftp_local_list(dir.path().to_string_lossy().into_owned()).unwrap();
        assert_eq!(listing.entries[0].name, "zdir");
        assert!(listing.entries[0].is_dir);
        assert_eq!(listing.entries[1].name, "b.txt");
    }
}
