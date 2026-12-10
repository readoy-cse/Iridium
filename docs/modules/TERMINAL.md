# Terminal Module

Purpose: manage local and SSH terminal sessions, PTY lifecycle, input/output, resizing, scrollback, and rendering inside a multi-tab, split-pane workspace.

Status: an initial Windows local shell session is implemented. It opens a native PTY, renders output in xterm.js, forwards input, handles resize, and closes through the process killer.

The terminal provides a right-click context menu for copying selected text and pasting clipboard contents.

Terminal sessions are hosted in workspace tabs; each side-by-side pane has its own tab collection, and inactive tabs remain mounted to preserve running sessions. The same workspace hosts Monaco text-editor tabs for local files and remote text files.

Remote text editing uses Tauri commands backed by the system OpenSSH SFTP client. It supports UTF-8 text up to 4 MB, requires a trusted key in OpenSSH `known_hosts` and key/agent authentication, and is not a full remote file browser or transfer manager.

## Public Interfaces

- `create_terminal`
- `write_terminal`
- `resize_terminal`
- `close_terminal`
- Tauri events: `terminal-output`, `terminal-exit`
