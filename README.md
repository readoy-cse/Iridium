# Iridium

Iridium is a local-first cross-platform Terminal, SSH, and SFTP desktop application.

## Technology

- Tauri 2
- React and TypeScript
- Vite
- Rust and Tokio
- SQLite for local application data

## Run locally

Install the JavaScript dependencies once:

```powershell
npm install
```

### Browser

Start the Vite development server:

```powershell
npm run dev
```

Open the URL printed by Vite (normally [http://localhost:1420](http://localhost:1420)). The browser is useful for checking the interface; features that call native Tauri commands, including the terminal and the network tools (port scan, ping, traceroute, DNS, WHOIS, HTTP, TLS, Wake-on-LAN), need the desktop app.

### Desktop app (Tauri)

Run the app in development mode:

```powershell
npm run tauri dev
```

Tauri starts Vite and opens the Iridium desktop window. To create a release build:

```powershell
npm run tauri build
```

Desktop development and builds require Rust/Cargo. Windows builds also require the Rust MSVC toolchain and Microsoft C++ Build Tools.

### Build the Windows .exe

Install once: Node.js, Rust (MSVC toolchain) and Microsoft C++ Build Tools. Then:

```powershell
npm install
npm run tauri build
```

Output is in `src-tauri/target/release/`:

- `iridium.exe`: the app itself
- `bundle/nsis/*-setup.exe` and `bundle/msi/*.msi`: installers

The first build takes a few minutes. Use `npm run tauri build -- --no-bundle` to skip the installers.

### Frontend production build

```powershell
npm run build
```

### Workspace and text editing

Use the dedicated Text Editor button in the left rail to create an editor tab.
The full-width top bar keeps Terminal/View/Help on the left, host search in the
center, and Terminal, New file, Open file, Remote, and Split actions on the right.
Each workspace pane keeps its own tabs. The editor supports common VS
Code-style shortcuts, including `Ctrl+S` to save, `Ctrl+F` to find, and
`Ctrl+H` to replace. Workspace shortcuts include `Ctrl+\` to toggle the split,
`Ctrl+1`/`Ctrl+2` to choose a pane, `Ctrl+O` to open a local file, and
`Ctrl+~` to open a terminal in the current workspace folder or active file's directory.

SSH profiles support the system's default key/agent, a selected private-key
file, or password authentication. Remembered passwords are stored in the
platform credential store, never in the saved profile or its export. Private
key passphrases remain with OpenSSH/ssh-agent and are not saved by Iridium.

Text-file operations are limited to UTF-8 files up to 4 MB. Remote editing uses
the system OpenSSH SFTP client and requires a trusted host key in the user's
OpenSSH `known_hosts` file plus key or SSH-agent authentication; password-only
SFTP is not supported. A selected private key is also used for remote editing.
Encrypted keys must be available through ssh-agent for non-interactive SFTP.
Remote editing is available in the desktop app, not the browser.

## Documentation

See [docs/INDEX.md](docs/INDEX.md) for architecture, implementation, security, testing, and handoff documentation.
