# Database Schema

SQLite will store non-secret application data. Planned entities include server groups, server profiles, connection history, host-key entries, settings, and transfer metadata.

Secrets will not be stored in SQLite. Private keys may be stored only with explicit user-managed paths or platform-backed secure storage according to platform policy.

The schema and migrations will be implemented and documented before persistence features are enabled.
