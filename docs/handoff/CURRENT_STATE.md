# Current State

Repository assessment found no existing Iridium implementation. A Tauri 2/React/TypeScript/Vite/Rust foundation has been scaffolded.

## Implemented

- Tauri 2 desktop scaffold
- React application shell
- Rust/Tauri entry point
- Initial project and architecture documentation
- npm dependency installation
- Microsoft Visual C++ Build Tools installation
- Tauri MSI and NSIS native release bundles
- Initial local terminal with xterm.js and portable-pty
- Terminal input, output, resize, exit, and close commands
- Compact, responsive application shell with consistent SVG iconography
- Saved host selection starts an OpenSSH process in the native terminal PTY
- SSH target validation and interactive host-key verification configuration
- SSH connection dialog with agent/default-key, password, and selected private-key authentication; includes Save Host and Save & Connect
- Remembered SSH passwords use Windows Credential Manager, macOS Keychain, or Linux Secret Service and are excluded from host profiles and exports
- Private-key paths are passed to OpenSSH terminal and SFTP sessions; key contents and passphrases are not stored by Iridium
- Saved password submission is limited to the expected host/user OpenSSH password prompt; transient Rust copies are zeroized
- Workspace tabs with independent left/right panes for terminal and Monaco editor tabs
- Local text-file open/save and remote text-file open/save over OpenSSH SFTP
- VS Code-style editor bindings and workspace shortcuts; quick New Host action in the Session Browser
- Compact, full-width top bar spans above the rail, side panel, and workspace; it keeps Terminal/View/Help first, saved-host search centered, and terminal/file/remote/split actions at the end
- Text-file safety limits: 4 MB maximum, valid UTF-8 only; remote SFTP requires a trusted host key and key/agent authentication, including a selected private key when configured
- SFTP browser: remote files can be opened directly into workspace Monaco editor tabs by double-click or the Open button; saving writes the file back through authenticated remote text-file commands
- Network Tools (`src/NetworkTools.tsx`): the rail's Network Tools button opens a left panel listing the tools in groups (Connectivity: Port scan, Ping, Traceroute; Lookup: DNS lookup, WHOIS; Web: HTTP check, TLS certificate; Utilities: Subnet calculator, Wake-on-LAN); the selected tool fills the page (no tabs on the page). Page layout: eyebrow + tool header, form card with target field, quick-target chips (This computer, saved hosts, last 6 targets kept in localStorage `iridium.netTargets`) and tool options, then results or a Ready state. Port scan: quick-range presets, progress state, summary strip and a table of open ports with service name, what each is used for (built-in table of ~80 well-known ports in `src-tauri/src/port_info.rs`) and, for localhost scans, the listening process name and PID (`netstat -ano` + `tasklist` on Windows, `lsof` on macOS/Linux; best effort). Ping: 4/10/20 packets, live per-reply latency bars and table, loss/min/avg/max. Traceroute: live hop table (3 probes, average, latency bar), reached/not-reached banner, Stop button. If another tool is still running, a banner offers Stop. Results can be copied as text
- Ping and traceroute (`src-tauri/src/net_tools.rs`) run the system `ping` and `tracert -d`/`traceroute -n` and stream parsed results to the UI through Tauri channels; output parsing does not depend on the display language; `cancel_network_tool` kills a running tool
- DevOps tools (`src/NetworkExtras.tsx`, shared helpers and the tool list in `src/netShared.tsx`; all keep their results when you switch tools): **DNS lookup** (`src-tauri/src/dns_lookup.rs`, own DNS client over UDP with TCP fallback; A/AAAA/CNAME/MX/NS/TXT/SOA/SRV/CAA, PTR for IP input; resolver 1.1.1.1, 8.8.8.8, 9.9.9.9 or a custom IP), **WHOIS** (`whois_lookup.rs`, TCP 43 starting at whois.iana.org and following up to 3 referrals), **HTTP check** and **TLS certificate** (`web_check.rs`, hand-written HTTP/1.1 client over rustls: status, redirect chain, headers, DNS/connect/TLS/wait/download timings, optional "Ignore TLS errors"; TLS check reads the chain with x509-parser and reports trust against the webpki-roots store, host-name match, expiry, key, SANs, SHA-256 fingerprint, and still shows an untrusted chain), **Subnet calculator** (pure TypeScript, IPv4 CIDR/netmask, binary view, split into smaller subnets), **Wake-on-LAN** (`wake_on_lan.rs`, UDP broadcast magic packet, default port 9; no reply is possible). Recent inputs for these tools are kept in localStorage (no secrets)
- Home page: hero with New host, Local terminal and Port scan / Ping / Traceroute buttons plus host and group counts; below it the group (folder) cards with New group / Import / Export, and an empty-state strip when no hosts are saved. Search results list matching hosts with Connect/Remove
- Icon rail highlights exactly one item (the last one clicked, if it is still showing); the icon rail is slim (38 px wide, 30 px buttons) and has a Network Tools button (port scan, ping, traceroute) between Text Editor and Sessions, so those three are no longer listed in the Tools panel; the Tools button uses a toolbox icon; the side panel default width is 228 px; Network Tools shows no helper text under the form
- TCP port scan (`scan_ports`) for localhost, IP addresses, and domain names, one host per scan and any valid range from 1 to 65535 (no port-count limit); remote hosts use a 1 s connect timeout, loopback 250 ms; runs as an async command on a blocking worker so the window stays responsive and streams progress (ports checked, newly found open ports) through a Tauri channel, so the page shows the port reached, a percentage bar and the open ports found so far; the Stop button calls `cancel_network_tool` and keeps the results found so far; the form defaults to 1–1024
- Compact Session Browser/Tools panel can be hidden or shown from the icon rail or View menu, and resized by dragging its divider
- The icon rail's Tools option opens a searchable, categorized in-app side panel; Text Editor is a separate rail action; terminal right-click menu supports copy and paste
- Session Browser/Tools panel defaults are narrower and denser; pointer and keyboard resizing remain available
- Appearance settings provide Midnight, Ocean, Violet, Forest, and Ember themes, a custom accent picker, interface/code font choices including custom installed font names, and adjustable code font size; preferences persist locally and can be reset
- Settings now include a Copyright tab for Iridium and third-party technology credits
- Copyright tab uses a redesigned author profile card, icon-based social links, app details strip, and compact technology chips
- Local terminal sessions accept an optional working directory; `Ctrl+~` and the Terminal menu open a terminal in the workspace folder or active local file directory
- The Windows low-level hotkey hook tracks Win and Space state and improves Win+Space command-palette handling
- App icons and the web favicon are generated from `src-tauri/icons/app-icon.svg`

- VS Code-style Explorer (`src/FileExplorer.tsx`, `src-tauri/src/file_explorer.rs`): rail Files button / Ctrl+Shift+E opens an Explorer side panel; File menu has Open file/Open folder/Close folder. Lazy folder tree (folders first), expand/collapse, keyboard nav (arrows, Enter, F2 rename, Del delete), inline New File/New Folder/Rename, right-click menu, refresh on window focus, active-file highlight, last folder remembered in localStorage `iridium.workspaceFolder`. Dragging a folder or file onto the window opens it (Tauri drag-drop event + `path_kind`). Opening an already-open file focuses its tab; rename/delete update open tabs. Local only (no remote folders)

- Everything opens as a workspace tab (VS Code style): Home, SFTP/Monitor/Find pages, each Network tool (one tab per tool, so terminal and editor tabs are never lost), terminals and editors. `WorkspaceView` tab kinds: terminal, editor, network, page; `openPage`/`openNetworkTool` are on its handle
- Telnet: the new-host dialog (`src/HostDialog.tsx`) has an SSH/Telnet switch (default port 23, no auth section); Rust `create_telnet_terminal` (`terminal.rs`) with protocol helpers in `telnet.rs` (IAC negotiation, TERMINAL-TYPE, NAWS resize, CR to CRLF). Telnet is plain text; remote file editing lists SSH hosts only
- Command palette (`src/CommandPalette.tsx`): grouped, keyboard driven, includes saved hosts and network tools; opens with Ctrl+Shift+P or Win+Space. Windows reserves Win+Space so the webview never sees it; `src-tauri/src/hotkey.rs` installs a low-level keyboard hook (windows-sys) that, only while an Iridium window is foreground, swallows Win+Space, cancels the Start menu and emits the `open-palette` event. Not yet tried on a real desktop. MultiExec (`src/MultiExec.tsx`) sends one command to the selected running terminals through `write_terminal`
- The side panel hides when its divider is dragged below ~110 px; the Session browser New host button is icon-only; Network tool chip rows stay on one line with "+N more"; minimal themed scrollbars; terminal padding moved onto `.xterm` so the fit addon no longer over-counts rows (last row was clipped)
- Settings: gear button at the bottom of the icon rail (no longer in the Tools panel); dialog has Appearance and Terminal tabs. Terminal tab (`src/TerminalSettings.tsx`): default local shell picked from auto-detected installed shells (`src-tauri/src/shells.rs`, `list_shells`; Windows: PowerShell 7, Windows PowerShell, CMD, WSL, Git Bash, nu/fish/zsh on PATH; Unix: `/etc/shells`) or a custom path plus arguments, cursor style, cursor blink, scrollback. These live in `AppearanceSettings` (`defaultShell`, `shellArgs`, `cursorStyle`, `cursorBlink`, `scrollback`). `create_terminal` takes `shell` (pwsh/wsl/cmd or a path, validated) and `shell_args`; the `+` button, top bar and New terminal all use the default shell
- Top bar Terminal menu: New local terminal, each detected shell, New host (SSH / Telnet), Connect to up to 8 saved hosts
- Tabs: flat VS Code-like style; drag to reorder or move between panes, implemented with pointer events in WorkspaceView (`startTabDrag`) because HTML5 drag and drop does not work in the Tauri window while native file-drop is enabled (all tab surfaces are rendered in one flat grid keyed by tab id, so terminals are not remounted and keep running when moved); dragging while unsplit shows a "drop to open on the right" zone; middle-click closes; wheel scrolls the strip; double-click on empty strip opens a terminal. Right-click menu: Close, Close Others, Close to the Right, Close Saved, Close All, Copy Path, Copy Relative Path, Reveal in File Explorer (`opener:allow-reveal-item-in-dir` capability), Reveal in Explorer View, Pin/Unpin (pinned tabs are skipped by bulk close), Split Right, Split & Move. Unsaved editors prompt once on bulk close. An empty pane shows Home instead of the old "open a terminal" placeholder
- Split behaviour: closing or moving the last tab of the right pane collapses the split; emptying the left pane while the right has tabs moves them left and unsplits; only the left pane shows Home when empty (a manually opened empty right pane stays blank)
- Terminal black gap fix: all xterm layers use the terminal theme colour (`.terminal-host` rules at the end of `App.css`)
- Note: the earlier lines in this file that say "the selected tool fills the page (no tabs on the page)" and that the Tools panel lists Settings are superseded by the tab behaviour above

- App logo: source is `src-tauri/icons/app-icon.svg` (dark glass squircle, iridescent cyan-to-pink `>` terminal prompt plus an I-beam text caret that also reads as the I of Iridium). All app icons (ico, icns, png sizes) are generated from it with `npx tauri icon src-tauri/icons/app-icon.svg` (delete the generated `android`/`ios` folders if not needed); the same SVG is the web favicon (`public/iridium.svg`)
- SFTP page (`src/SftpPage.tsx`, `src-tauri/src/sftp.rs`): native russh/russh-sftp client with local and remote panes, browse/rename/delete/new folder, recursive upload/download with progress and cancel, known_hosts verification with fingerprint confirmation, agent/key/password auth. Also: pointer-based drag and drop between panes and from Explorer onto the remote pane, and an SFTP button on SSH terminal toolbars that opens and connects. Drag and drop and the button were only build-checked (`npm run build`), not run in the desktop window. See `docs/modules/SFTP.md`

- SFTP fix: main SFTP tab shows local + remote panes again (it had been remote-only); terminal SFTP button docks a remote-only SFTP panel inside that terminal tab (per-tab, multiple hosts at once, no pane split). `npm run build` passes; not run in the desktop window.

- Terminal clipboard now behaves like Windows Terminal: right-click copies the selection (and clears it) or pastes when nothing is selected (no menu); Ctrl+C copies only with a selection, Ctrl+Shift+C/Ctrl+Insert copy, Ctrl+V/Ctrl+Shift+V/Shift+Insert paste. Uses `tauri-plugin-clipboard-manager` (capabilities `clipboard-manager:allow-read-text/write-text`) instead of `navigator.clipboard`. Win+Space hook now passes a real module handle (`GetModuleHandleW`) to `SetWindowsHookExW` and logs if installation fails. `npm run build` and `cargo check` pass; not run in the desktop window (needs a rebuild/restart of the app).
- Termius-style host icons: after an SSH terminal connects, `detect_host_os` (`sftp.rs`) opens a short SFTP connection (same auth and known_hosts rules, no prompts), reads `/etc/os-release` `ID=` (macOS/FreeBSD by file probe, else `linux`) and the app stores it as `Host.os` in `iridium.hosts`. `src/HostOsIcon.tsx` maps the id to a brand icon (react-icons/si) on the Home host rows and the Sessions panel; unknown or not-yet-detected hosts keep the generic server icon. Hosts that need a password prompt or an unknown host key are skipped silently. Parser unit test passes; `npm run build` and `cargo check` pass; not run against a real server.

## Not implemented

- Native russh-based SSH engine
- SFTP transfer queue/resume, chmod (the two-pane SFTP browser itself is implemented; see below)
- SQLite persistence
- Password-only SFTP authentication and Android secure credential storage

## Verification

- SFTP: `cargo test --lib` 76 passed (8 new in `sftp.rs`: path helpers, permission strings, upload planning, local listing), `npm run build` passes. NOT tested against a real SSH server (none available on this PC) and not run in the desktop window: connect, host-key prompt, listing, transfers and every auth method still need a manual check

- Pointer-based tab drag, split auto-collapse and the Win+Space hook (`hotkey.rs`) were built (`tsc`, `npm run build`, `cargo test` 69 passed) but not exercised in the desktop window

- Settings/shell picker/tab menu/drag-drop work: `cargo test --lib` 69 passed (new `shells` test), `npm run build` passes; Home tab, rail Settings icon and tab strip checked in headless Edge only. Not run in the desktop window: shell detection on this PC, launching a custom shell, tab drag-drop between panes, the tab context menu, Reveal in File Explorer

- Telnet/tabs/palette work: `cargo test --lib` 68 passed (4 new telnet tests), `npm run build` passes; Home-as-tab and the icon-only New host button checked in headless Edge. Telnet against a real server, MultiExec, the palette, the host dialog, Network tool tabs and the terminal-row fix were not run in the desktop window

- Explorer: `npm run build` and `cargo test` (64 passed, incl. 3 new file_explorer tests) pass; the Explorer UI, native Open Folder dialog and drag-and-drop were not run in the real desktop window

- `cargo test --manifest-path src-tauri/Cargo.toml`: all Rust tests passed, including parser tests for ping/tracert/traceroute/netstat/tasklist/lsof output, a real loopback ping and traceroute, and cancelling a running trace; the ignored network tests (`-- --ignored`) pinged and traced 1.1.1.1 (3/3 replies, 6 hops, reached) and scanned example.com:443; the DNS (example.com A/MX/TXT/NS, reverse 1.1.1.1), WHOIS (github.com via IANA → Verisign → MarkMonitor, 1.1.1.1 via APNIC), TLS (example.com trusted; expired/self-signed/wrong-host badssl.com reported correctly) and HTTP (http://github.com redirected to https, timings) ignored tests passed against the live internet; unit tests use crafted DNS packets, local HTTP servers and a loopback UDP socket for Wake-on-LAN (61 passing, 5 ignored)
- `npm run build`: passed after the Home and Network Tools redesign; both pages and all nine Network Tools pages (DNS, WHOIS, HTTP, TLS, Subnet, Wake-on-LAN included) checked in headless Edge with a mocked backend (wide, narrow, running, packet-loss and stopped states), not in the real desktop window. The macOS/Linux `ping`/`traceroute`/`lsof` code paths are untested on those systems
- `cargo test --manifest-path src-tauri/Cargo.toml`: all 15 Rust tests passed, including credential-key validation, password-prompt matching, private-key path validation, and local text-file read/write cases
- `npm run build`: passed after the SSH authentication and connection-dialog changes; Vite reports a >500 kB JavaScript chunk warning
- `npm run build`: passed after implementing appearance settings and theme styling; Vite reports a >500 kB JavaScript chunk warning
- `npm run tauri build`: passed with the authentication changes; produced Windows MSI and NSIS bundles
- `npm audit --omit=dev`: 0 vulnerabilities
- Browser UI verified at `http://localhost:1420`; Monaco loaded, dirty-state indicators updated, `Ctrl+F` opened Find, and `Ctrl+\` toggled the second pane
- Browser UI verified that the new top bar presents menus, centered search, and workspace actions in the requested order; Split action opens the right pane
- Browser UI verified that the top bar spans the full window with the side panel both shown and hidden
- Browser UI verified that Home remains visible beneath the compact top bar, and switching to the workspace still displays editor tabs
- Browser UI verified the narrower side panel at its responsive default width and confirmed keyboard resizing still adjusts it
- Browser UI verified the SSH connection dialog's agent, password, and private-key states and Save/Save & Connect actions
- Browser UI verified the Appearance dialog layout, live Ocean theme and custom accent changes, code-font selection, and persistence after reload; test preferences were reset to defaults
- Home view refreshed with a welcome panel, connection quick-action cards, group summary, and an empty-host onboarding action
- Native file dialogs, OS credential-store reads/writes, live SSH authentication, and live remote SFTP against an SSH host have not been exercised
