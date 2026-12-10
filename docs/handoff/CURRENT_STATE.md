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

## Not implemented

- Native russh-based SSH engine
- Full SFTP file browser and transfer manager (remote text editing is implemented as a limited workflow)
- SQLite persistence
- Password-only SFTP authentication and Android secure credential storage

## Verification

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
