# Troubleshooting

## Native linker not found

If Rust reports `link.exe` not found, install Microsoft Visual C++ Build Tools with the Desktop development with C++ workload and reopen the terminal.

## Cargo not found

Ensure `%USERPROFILE%\ .cargo\bin` is on `PATH`, or invoke Rust from an initialized developer terminal.
