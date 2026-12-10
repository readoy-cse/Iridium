# SSH Module

Purpose: connect to saved SSH hosts and attach an interactive remote shell to the terminal UI.

## Current Implementation

The initial SSH connection path starts the system OpenSSH `ssh` client inside the existing native PTY. The process receives host, username, and port as separate arguments; values are not concatenated into a shell command. `StrictHostKeyChecking=ask` is explicit so first-use verification stays interactive and changed host keys are rejected by OpenSSH.

Password prompts are handled by OpenSSH in the PTY. No passwords or passphrases are stored by Iridium. OpenSSH key files and ssh-agent behavior are currently managed by the installed OpenSSH client.

The app's saved host profiles are currently stored in browser local storage and contain only display name, host, username, port, and group ID.

## Limitations

- Requires the system OpenSSH client on `PATH`.
- Host-key verification uses the user's OpenSSH `known_hosts`, not an Iridium-managed store.
- No in-app authentication selector, credential vault, connection timeout preference, or keepalive configuration yet.
- SSH runs as a child process; the planned russh integration is not implemented.
- No server connection could be tested without a user-provided reachable SSH endpoint.
