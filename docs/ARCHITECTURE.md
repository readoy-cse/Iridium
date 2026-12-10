# Architecture

## Initial Structure

```mermaid
flowchart LR
  UI[React UI] --> API[Typed Tauri Commands and Events]
  API --> Shell[Application Services]
  Shell --> Terminal[Terminal Manager]
  Shell --> SSH[SSH Manager]
  Shell --> SFTP[SFTP Manager]
  Shell --> DB[SQLite]
  Shell --> Secrets[Platform Secure Storage]
```

The frontend communicates with Rust through explicit Tauri commands and events. Native modules remain independently replaceable and platform-specific implementations sit behind traits or abstractions.

## Boundaries

- UI: React components, views, and presentation state
- Application shell: navigation and cross-module workflows
- Terminal: session lifecycle and PTY
- SSH: connection and authentication
- SFTP: remote operations and transfers
- Storage: SQLite and secure secrets
- Platform: Windows, Linux, and Android implementations
