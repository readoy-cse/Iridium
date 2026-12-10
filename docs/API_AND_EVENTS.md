# API and Events

Frontend-native communication will use typed Tauri commands and events. Rust return values and TypeScript request types must correspond exactly.

The terminal module exposes:

- `create_terminal() -> String`
- `create_ssh_terminal(host, username, port, hostId, authMethod, privateKeyPath?) -> String`; spawns OpenSSH in a PTY with interactive host-key confirmation and the selected authentication method (`agent`, `password`, or `privateKey`)
- `write_terminal(sessionId, data)`
- `resize_terminal(sessionId, cols, rows)`
- `close_terminal(sessionId)`
- `save_ssh_password(hostId, password)` and `delete_ssh_password(hostId)` store/remove a host password through the OS credential store. Password retrieval is native-only.

Text-file commands:

- `read_text_file(path) -> String` and `write_text_file(path, content)` for local files
- `read_remote_text_file(host, username, port, remotePath, privateKeyPath?) -> String` and `write_remote_text_file(host, username, port, remotePath, privateKeyPath?, content)` for remote files via the system OpenSSH SFTP client
- Local and remote text files are limited to 4 MB and must contain valid UTF-8 text without NUL bytes.
- Remote SFTP uses batch mode and strict host-key checking; it requires a trusted OpenSSH `known_hosts` entry and a private key or SSH-agent authentication. Saved passwords are not used by SFTP.

Events:

- `terminal-output`: `{ session_id, data }`
- `terminal-exit`: `{ session_id }`
