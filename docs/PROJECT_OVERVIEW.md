# Project Overview

Iridium is a local-first Terminal, SSH, and SFTP application focused on Windows, with planned Linux and Android support.

Core capabilities are local terminal sessions, saved SSH profiles, host-key verification, SSH authentication, remote file transfer, server organization, connection history, and a modern keyboard-first interface.

The product is intentionally not cloud-synchronized and does not require an account.

## Constraints

- Secure secrets must use platform secure storage.
- SSH host keys must be verified and recorded locally.
- Frontend code must not directly access SSH or filesystem implementations.
- Android support will respect application sandbox restrictions.
