# Session Log

## 2026-12-12

- Objective: add Settings copyright information, fix application icon assets, improve Win+Space handling, and add folder-aware terminal launch
- Work completed: added a Copyright settings tab, regenerated icon assets from `app-icon.svg`, updated the web title/favicon source, tracked Win/Space state in the Windows hook, and passed an optional working directory into local Tauri terminals
- Added: `Ctrl+~` opens a terminal in the open workspace folder or active local file directory; the Terminal menu also provides “Open terminal in current folder”
- Verification: `npm run build` passed; icon assets were regenerated; Rust test/check commands were blocked by Windows linker `LNK1104` output DLL access failures in the shared environment
- Development-server recovery: stopped stale Tauri/Vite/Rust-analyzer proc-macro processes, ran `cargo clean`, and restarted `npm run tauri dev`
- Recovery verification: Vite served `http://localhost:1420/` with HTTP 200, Cargo completed the debug build, and `target\debug\iridium.exe` started successfully (PID 23640)
- Copyright update: added personal holder information for `readoy.bro.bo` and identified it as the personal portfolio in Settings
- Author profile update: expanded Settings Copyright with Sakib H. Readoy's name, Shomvob Technologies Ltd role, and LinkedIn/GitHub/personal portfolio links
- Copyright layout update: added themed Lucide icons, equal three-column link alignment, and compacted the copyright/app-description spacing
- Vite duplicate-process fix: added `scripts/ensure-vite.mjs` and changed Tauri `beforeDevCommand` to reuse a healthy server on `127.0.0.1:1420` or start Vite with `--strictPort`
- Copyright redesign: replaced the plain profile text layout with an SR avatar hero card, structured profile-link cards, a compact Iridium details card, and a technology-chip footer
- Copyright copy refinement: corrected the author name to `Sakib_H. Readoy`, added `v0.1.0` beside Iridium, and included text editor support in the app description
- Top chrome and host drag: merged Iridium title, menus, search, workspace actions and window controls into one custom title/action bar; replaced left-host HTML drag with Tauri-friendly pointer drag for cross-group moves and reordering
- Window controls: added explicit Tauri close/minimize/toggle-maximize capabilities and guarded handlers for the custom title bar
- SFTP editor integration: remote file double-click and an Open toolbar action now create a remote Monaco editor tab, using existing authenticated read/write remote text-file commands
- Terminal SFTP action: SSH terminal now opens the native SFTP page in the right split pane and reuses the existing SFTP tab instead of creating a new tab
- Split SFTP layout: remote-only browser view removes the local pane, keeps Upload/Open/Download controls, and split-pane mouse drag can resize the left/right workspace widths
- Minimal split SFTP: right-pane SFTP gets a compact toolbar, 24px actions/rows, reduced padding and hidden footnote while normal SFTP tabs remain unchanged
- Split SFTP host flow: compact right-pane mode removes host dropdown, Connect/Disconnect controls, and connection status; the host is selected automatically by the terminal SFTP action
- Split SFTP host fix: terminal SFTP requests now pass and connect the exact target host directly, instead of waiting for dropdown/host state synchronization
- Split SFTP parity: force-remount the SFTP tab by request nonce so the right pane cannot retain a previous host, and add an under-pane button that moves the same SFTP tab to the full left workspace with the same host session
- Host stale-state fix: SFTP tab key now includes the requested host ID and nonce, and terminal SFTP requests directly set/connect the exact target host
- Split SFTP actions: Upload and Download are adjacent in the compact toolbar
- SFTP editor: remote text read/write now use the active russh SFTP session APIs, avoiding the legacy OpenSSH batch usage error
- Host organization: added expandable group folders on Home and in the left Session Browser, host drill-down/connect actions, indentation, and drag-and-drop for cross-group moves and host reordering
- Verification: `npm run tauri dev` completed without the command-lock error, Vite returned HTTP 200, and the desktop app process is running

## 2026-12-09

- Objective: establish repository assessment and initial Tauri foundation
- Work completed: scaffolded Tauri 2/React/TypeScript, installed npm dependencies and Rustup, removed the template greeting command, created the initial application shell and documentation structure
- Files: root configuration, `src/`, `src-tauri/`, `docs/`, `README.md`, `AGENTS.md`
- Architecture decisions: React remains separate from native behavior through future typed Tauri commands/events
- Commands: `npm install`, `npm run build`, `npm run tauri build`, `winget install Rustlang.Rustup`
- Build results: frontend passed; native build failed at `link.exe` not found
- Remaining work: complete MSVC prerequisites, verify native build, implement local terminal

## 2026-12-09 Terminal Foundation

- Objective: implement and verify the next development phase
- Work completed: installed Microsoft C++ Build Tools, verified Tauri MSI/NSIS release bundles, added xterm.js and portable-pty, implemented native PTY commands and an initial terminal UI
- Files: `src/TerminalView.tsx`, `src/App.tsx`, `src-tauri/src/terminal.rs`, `src-tauri/src/lib.rs`, terminal/API/handoff documentation
- Architecture decisions: native PTY lifecycle is owned in Rust and streamed to React through Tauri events
- Commands: npm dependency installs, cargo dependency installs, `npm run build`, `cargo check`, `npm run tauri build`
- Build results: frontend passed; Rust cargo check passed; native release produced MSI and NSIS bundles
- Remaining work: runtime desktop verification, terminal lifecycle tests, multiple tabs

## 2026-12-09 UI Refinement

- Objective: make the application UI feel more modern, premium, and less bulky
- Work completed: replaced text glyphs with SVG icons, tightened navigation and content spacing, refined cards/buttons/modals, added responsive sidebar behavior
- Files: `src/App.tsx`, `src/App.css`, `package.json`, `package-lock.json`, UI handoff docs
- Verification: `npm run build` passed; local preview reviewed at a narrow viewport
- Remaining work: SSH and SFTP are still placeholders and require their own feature implementation

## 2026-12-09 SSH Initial Connection

- Objective: make saved hosts open real SSH sessions instead of local shells
- Work completed: added a Tauri SSH terminal command using the installed OpenSSH client inside portable-pty; wired saved-host selection to SSH terminal; added host/user/port validation tests
- Security decisions: pass process arguments separately, set strict interactive host-key checking, never store or pass passwords from frontend state
- Tests/build: three Rust SSH target validation tests passed; frontend build passed
- Environment check: OpenSSH for Windows 9.5p2 is installed
- Limitation: no reachable test server or credentials were supplied, so end-to-end remote authentication remains unverified
- Next: test with an authorized reachable SSH host; add auth selector and session management

## SFTP page

- Replaced the placeholder SFTP page with a working native SFTP client (russh 0.66 + russh-sftp 4.0, `ring` backend). New: `src-tauri/src/sftp.rs`, `src/SftpPage.tsx`, SFTP CSS at the end of `App.css`. Unit tests and the frontend build pass; live server testing is still outstanding.
