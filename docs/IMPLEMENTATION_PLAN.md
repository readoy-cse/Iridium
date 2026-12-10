# Implementation Plan

| Phase | Goal | Status |
|---|---|---|
| 0 | Inspect repository, validate stack, define architecture | Complete |
| 1 | Tauri foundation and application shell | Complete |
| 2 | Local terminal and PTY | Initial implementation |
| 3 | SSH engine and saved profiles | OpenSSH profiles with secure saved passwords and private-key selection; live host testing pending |
| 4 | SFTP engine and file workflows | Initial remote text editing with private-key/agent auth; full browser/transfers not started |
| 5 | Integrated workflows | Not started |
| 6 | Tests, security, packaging, release | Not started |
| 7 | Linux and Android preparation | Not started |

The next task is to test password storage, private-key authentication, and remote text editing against a reachable host in the native desktop app, then improve connection lifecycle feedback before expanding to a full SFTP browser and transfer workflow.
