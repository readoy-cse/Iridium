# UI Module

Purpose: application shell, server navigation, terminal/editor workspace, and status surfaces.

Status: initial Tauri/React shell with a dark workspace is implemented. The compact side panel can switch between the Session Browser and a searchable, category-based Tools panel, and can be resized or hidden. A quick New Host action is available in the Session Browser. The workspace supports independent tabs in left/right panes, local and remote text-editor tabs, and terminal tabs that remain mounted when inactive. The editor is backed by locally bundled Monaco assets.

The compact, full-width top bar spans above the rail, side panel, and workspace. It places Terminal/View/Help first, saved-host search in the center, and terminal/file/remote/split actions last. Home and feature views occupy the content row beneath it. Workspace controls include split toggle, pane selection, and keyboard navigation. A dedicated Text Editor action in the left rail opens a new editor tab; local and remote file-opening controls are in the top bar, not the Tools panel. Remote text operations require the desktop app.

The Session Browser and Tools panel use a narrower default width with reduced internal spacing while retaining the drag and keyboard resizer.

The Home view provides a welcome summary, quick host/group/import/export actions, server-group cards, and a first-host call to action when no hosts are saved. It uses a compact responsive layout so the welcome panel and actions fit cleanly alongside the navigation and full-width top bar.

The New SSH Connection dialog separates connection details from authentication. It supports the system SSH agent/default key, a selected private-key file, or password authentication, with Save Host and Save & Connect actions. Remembered passwords are stored only in the OS credential store; private-key passphrases stay with OpenSSH or ssh-agent.

The Appearance window provides five dark color presets, a custom accent color, interface and code font choices (including custom installed font names), and adjustable code font size. Theme, accent, and font changes preview live across the app shell, Monaco editor, and xterm terminal, and are saved locally in the browser/app profile. Reset restores the default appearance.
