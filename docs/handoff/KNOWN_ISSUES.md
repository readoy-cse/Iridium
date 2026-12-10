# Known Issues

- Native Tauri build prerequisites are installed and native builds pass.
- Terminal still lacks multiple tabs and split panes.
- Terminal shell selection uses `COMSPEC` on Windows and `SHELL` on other platforms.
- End-to-end PTY behavior requires manual desktop verification.
- The application shell uses disabled placeholders for unimplemented navigation.
- SSH starts the system OpenSSH client and requires `ssh` on PATH; no real remote endpoint has been tested.
- SSH host keys use OpenSSH `known_hosts`; Iridium does not yet provide its own host-key manager.
- SSH, SFTP, saved profiles, and secure credential storage do not yet have durable native storage.
