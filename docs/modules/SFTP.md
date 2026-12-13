# SFTP Module

Purpose: browse local and remote filesystems and transfer files.

Status: implemented as a native client (`src-tauri/src/sftp.rs`, UI in `src/SftpPage.tsx`) using russh 0.66 + russh-sftp 4.0 (russh built with the `ring` backend, because `aws-lc-rs` needs NASM/CMake on Windows).

## Behaviour
- Two-pane page: local (left) and remote (right). Pick a saved SSH host and press Connect.
- Auth: SSH agent (Windows OpenSSH agent pipe, Pageant, or `SSH_AUTH_SOCK`) then unencrypted `~/.ssh/id_ed25519|id_ecdsa|id_rsa`; private-key file (asks for the passphrase when the key is encrypted); password (saved one from the OS credential store, otherwise asked and used for the session only; falls back to keyboard-interactive).
- Host keys are checked against `~/.ssh/known_hosts`. Unknown host: the UI shows the SHA-256 fingerprint and only saves it after the user confirms. Changed key: connection refused with a warning.
- Operations: list, parent/path entry, refresh, new folder, rename, delete (recursive for folders), upload/download of files and whole folders with a progress bar and Cancel. Multi-select with Ctrl/Shift; double-click a folder to open it or a file to transfer it.
- Commands: `sftp_connect`, `sftp_disconnect`, `sftp_list`, `sftp_mkdir`, `sftp_rename`, `sftp_delete`, `sftp_local_*`, `sftp_upload`, `sftp_download`, `sftp_cancel_transfer`. Progress streams through a Tauri `Channel<TransferEvent>`.

## Drag and drop and terminal shortcut
- Pointer-based drag (HTML5 DnD does not work while Tauri native file drop is on): drag rows between panes to upload/download, or onto a folder row to transfer into it; dragging onto a folder in the same pane moves the items. Files dragged in from Windows Explorer onto the remote pane (or a remote folder) upload; `App.tsx` skips its open-in-editor drop handler when the drop lands on `.sftp-page`.
- SSH terminals have an SFTP button in their toolbar. It docks a remote-only SFTP panel INSIDE that terminal tab (`TerminalTab.sftpOpen`, rendered in `WorkspaceView` as `.terminal-sftp-side`), connected to that terminal's own host. It belongs to the tab: switching to another tab hides it, the pane split is not used, and every SSH terminal can have its own panel and connection at the same time. The X button or the SFTP button closes it (and disconnects). Its "Open main SFTP tab" button switches to the main tab. Remote pane has back/forward/parent buttons and an edit button.
- The main SFTP tab (`sftp`) is always the full local + remote two-pane view and is independent of terminals.

## Limits
- Uploads and downloads overwrite existing files without asking; no resume, no queue (one transfer at a time), no chmod, .
- Telnet hosts are not offered.
- Remote text editing in the editor still uses the older OpenSSH `sftp` batch path in `text_files.rs`.
