import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  Activity,
  Check,
  ChevronDown,
  ChevronsUpDown,
  Columns2,
  Command,
  Download,
  FileCode,
  FilePlus2,
  Folder,
  Grid2X2,
  House,
  List,
  Monitor,
  Network,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RotateCcw,
  ScanLine,
  Search,
  Server,
  Route,
  Settings2,
  SquareTerminal,
  Type,
  Upload,
  X,
  Toolbox,
  Zap,
  type LucideIcon,
} from "lucide-react";
import "./App.css";
import { WorkspaceView, type WorkspaceViewHandle } from "./WorkspaceView";
import type { LocalShell } from "./TerminalView";
import type { WorkspaceHost } from "./workspaceTypes";
import { invoke } from "@tauri-apps/api/core";
import NetworkTools from "./NetworkTools";
import NetworkExtras from "./NetworkExtras";
import { isExtraTool, NET_GROUPS, NET_TOOLS, type NetTool } from "./netShared";
import { open as choosePrivateKey } from "@tauri-apps/plugin-dialog";
import {
  APPEARANCE_STORAGE_KEY,
  CODE_FONT_OPTIONS,
  DEFAULT_APPEARANCE,
  THEME_PRESETS,
  UI_FONT_OPTIONS,
  contrastingTextColor,
  normalizeAppearance,
  resolveCodeFont,
  resolveUiFont,
  type AppearanceSettings,
  type ThemeId,
  type UiFontId,
  type CodeFontId,
} from "./appearance";

type SshAuthMethod = "agent" | "password" | "privateKey";

type Host = {
  id: string;
  name: string;
  address: string;
  username: string;
  port: number;
  groupId: string;
  authMethod: SshAuthMethod;
  privateKeyPath?: string;
};

type HostGroup = {
  id: string;
  name: string;
};

type View = "home" | "terminal" | "sessions" | "folders" | "sftp" | "find" | "monitor" | "settings" | "network";
type SidePanelMode = "sessions" | "tools" | "network";
type RailItem = "home" | "editor" | "network" | "sessions" | "tools";
type ToolAction =
  | "shell-pwsh"
  | "shell-wsl"
  | "shell-cmd"
  | "new-group"
  | "new-host"
  | "sftp"
  | "multiexec"
  | "find"
  | "palette"
  | "monitor"
  | "settings";

type AppShellStyle = CSSProperties & {
  "--session-panel-width": string;
  "--app-background": string;
  "--rail-background": string;
  "--panel-background": string;
  "--workspace-background": string;
  "--surface": string;
  "--surface-raised": string;
  "--surface-hover": string;
  "--border": string;
  "--input-background": string;
  "--modal-background": string;
  "--terminal-background": string;
  "--editor-background": string;
  "--accent": string;
  "--accent-strong": string;
  "--accent-soft": string;
  "--accent-contrast": string;
  "--code-font": string;
  "--code-font-size": string;
};

const STORAGE_HOSTS = "iridium.hosts";
const STORAGE_GROUPS = "iridium.groups";
const MIN_SESSION_PANEL_WIDTH = 160;
const MAX_SESSION_PANEL_WIDTH = 480;
const DEFAULT_SESSION_PANEL_WIDTH = 228;
const TOOL_CATEGORIES = ["Workspace", "Connections", "Utilities", "Preferences"] as const;
const TOOL_ACTIONS: { id: ToolAction; label: string; icon: string; description: string; category: typeof TOOL_CATEGORIES[number] }[] = [
  { id: "shell-pwsh", label: "PowerShell", icon: "terminal", description: "Open a PowerShell terminal", category: "Workspace" },
  { id: "shell-wsl", label: "WSL", icon: "terminal", description: "Open a WSL terminal", category: "Workspace" },
  { id: "shell-cmd", label: "Command Prompt", icon: "terminal", description: "Open a CMD terminal", category: "Workspace" },
  { id: "multiexec", label: "MultiExec", icon: "grid", description: "View active sessions", category: "Workspace" },
  { id: "palette", label: "Palette", icon: "palette", description: "Find and run commands", category: "Workspace" },
  { id: "new-host", label: "Quick", icon: "quick", description: "Connect to a host", category: "Connections" },
  { id: "new-group", label: "Folder", icon: "folder", description: "Organize saved hosts", category: "Connections" },
  { id: "sftp", label: "SFTP", icon: "sftp", description: "Browse and transfer files", category: "Connections" },
  { id: "find", label: "Find", icon: "search", description: "Search saved hosts", category: "Utilities" },
  { id: "monitor", label: "Monitor", icon: "monitor", description: "View session status", category: "Utilities" },
  { id: "settings", label: "Settings", icon: "settings", description: "Manage preferences", category: "Preferences" },
];

function Icon({ name }: { name: string }) {
  const icons: Record<string, LucideIcon> = {
    terminal: SquareTerminal,
    file: FileCode,
    folder: Folder,
    quick: Zap,
    sftp: Server,
    grid: Grid2X2,
    search: Search,
    palette: Command,
    chart: Activity,
    settings: Settings2,
    monitor: Monitor,
    sessions: List,
    tools: Toolbox,
    network: Network,
    close: X,
    upload: Upload,
    download: Download,
    add: Plus,
    chevron: ChevronDown,
    expand: ChevronsUpDown,
    home: House,
  };
  const IconComponent = icons[name] ?? Grid2X2;
  return <span className="icon" aria-hidden="true"><IconComponent size={17} strokeWidth={1.8} /></span>;
}

function readStored<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSshAuthMethod(value: unknown): value is SshAuthMethod {
  return value === "agent" || value === "password" || value === "privateKey";
}

function isTauriApp() {
  return "__TAURI_INTERNALS__" in window;
}

function normalizeHostProfile(value: unknown): Host | null {
  if (!isRecord(value) || typeof value.address !== "string" || !value.address.trim()) return null;
  const address = value.address.trim();
  const id = typeof value.id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value.id)
    ? value.id
    : crypto.randomUUID();
  const authMethod = isSshAuthMethod(value.authMethod) ? value.authMethod : "agent";
  const privateKeyPath = authMethod === "privateKey"
    && typeof value.privateKeyPath === "string"
    && value.privateKeyPath.length <= 4096
    && !value.privateKeyPath.split("").some((character) => character.charCodeAt(0) < 32)
    ? value.privateKeyPath
    : undefined;

  return {
    id,
    name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : address,
    address,
    username: typeof value.username === "string" ? value.username : "",
    port: typeof value.port === "number" && Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535
      ? value.port
      : 22,
    groupId: typeof value.groupId === "string" && value.groupId ? value.groupId : "my-servers",
    authMethod,
    ...(privateKeyPath ? { privateKeyPath } : {}),
  };
}

function readStoredHosts(): Host[] {
  const stored = readStored<unknown>(STORAGE_HOSTS, []);
  return Array.isArray(stored)
    ? stored.map(normalizeHostProfile).filter((host): host is Host => host !== null)
    : [];
}

function Modal({
  title,
  children,
  onClose,
  className,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className={`modal ${className ?? ""}`} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <h2>{title}</h2>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </header>
        {children}
      </section>
    </div>
  );
}

function MainApp() {
  const [view, setView] = useState<View>("home");
  const [sessionPanelVisible, setSessionPanelVisible] = useState(() => window.innerWidth > 520);
  const [sidePanelMode, setSidePanelMode] = useState<SidePanelMode>("sessions");
  const [railPick, setRailPick] = useState<RailItem>("home");
  const [workspaceSplit, setWorkspaceSplit] = useState(false);
  const [sessionPanelWidth, setSessionPanelWidth] = useState(() =>
    window.innerWidth <= 640 ? MIN_SESSION_PANEL_WIDTH : window.innerWidth <= 900 ? 196 : DEFAULT_SESSION_PANEL_WIDTH,
  );
  const [hosts, setHosts] = useState<Host[]>(readStoredHosts);
  const [groups, setGroups] = useState<HostGroup[]>(() =>
    readStored(STORAGE_GROUPS, [{ id: "my-servers", name: "My Servers" }]),
  );
  const [appearance, setAppearance] = useState<AppearanceSettings>(() =>
    normalizeAppearance(readStored<unknown>(APPEARANCE_STORAGE_KEY, DEFAULT_APPEARANCE)),
  );
  const [selectedGroup, setSelectedGroup] = useState("my-servers");
  const [search, setSearch] = useState("");
  const [quickTarget, setQuickTarget] = useState("");
  const [modal, setModal] = useState<"host" | "group" | "palette" | "settings" | null>(null);
  const [authMethod, setAuthMethod] = useState<SshAuthMethod>("agent");
  const [privateKeyPath, setPrivateKeyPath] = useState("");
  const [savePassword, setSavePassword] = useState(true);
  const [hostSaving, setHostSaving] = useState(false);
  const [hostFormError, setHostFormError] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [netTool, setNetTool] = useState<NetTool>("scan");
  const [toolSearch, setToolSearch] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<WorkspaceViewHandle>(null);
  const sessionPanelDrag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const selectedTheme = THEME_PRESETS.find((theme) => theme.id === appearance.theme) ?? THEME_PRESETS[0];
  const shellStyle: AppShellStyle = {
    "--session-panel-width": `${sessionPanelWidth}px`,
    "--app-background": selectedTheme.background,
    "--rail-background": selectedTheme.rail,
    "--panel-background": selectedTheme.panel,
    "--workspace-background": selectedTheme.workspace,
    "--surface": selectedTheme.surface,
    "--surface-raised": selectedTheme.surfaceRaised,
    "--surface-hover": selectedTheme.surfaceHover,
    "--border": selectedTheme.border,
    "--input-background": selectedTheme.input,
    "--modal-background": selectedTheme.modal,
    "--terminal-background": selectedTheme.terminal,
    "--editor-background": selectedTheme.editor,
    "--accent": appearance.accentColor,
    "--accent-strong": appearance.accentColor,
    "--accent-soft": `color-mix(in srgb, ${appearance.accentColor} 18%, transparent)`,
    "--accent-contrast": contrastingTextColor(appearance.accentColor),
    "--code-font": resolveCodeFont(appearance),
    "--code-font-size": `${appearance.codeFontSize}px`,
    fontFamily: resolveUiFont(appearance),
  };

  useEffect(() => {
    localStorage.setItem(STORAGE_HOSTS, JSON.stringify(hosts));
  }, [hosts]);

  useEffect(() => {
    localStorage.setItem(STORAGE_GROUPS, JSON.stringify(groups));
  }, [groups]);

  useEffect(() => {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
  }, [appearance]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 2600);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const filteredHosts = hosts.filter((host) => {
    const matchesGroup = host.groupId === selectedGroup;
    const haystack = `${host.name} ${host.address} ${host.username}`.toLowerCase();
    return matchesGroup && (!search || haystack.includes(search.toLowerCase()));
  });
  const filteredTools = TOOL_ACTIONS.filter((tool) =>
    `${tool.label} ${tool.description} ${tool.category}`.toLowerCase().includes(toolSearch.trim().toLowerCase()),
  );

  const selectTheme = (themeId: ThemeId) => {
    const theme = THEME_PRESETS.find((preset) => preset.id === themeId);
    if (!theme) return;
    setAppearance((current) => ({ ...current, theme: theme.id, accentColor: theme.accent }));
  };

  const updateAccentColor = (accentColor: string) => {
    setAppearance((current) => ({ ...current, accentColor }));
  };

  const resetAppearance = () => setAppearance({ ...DEFAULT_APPEARANCE });

  const openQuickHost = () => {
    setQuickTarget("");
    setAuthMethod("agent");
    setPrivateKeyPath("");
    setSavePassword(true);
    setHostFormError("");
    setModal("host");
  };

  const openShell = (shell?: LocalShell) => {
    workspaceRef.current?.openTerminal(undefined, shell);
    setView("terminal");
  };

  const openLocalTerminal = () => openShell();

  const openTextEditor = () => {
    workspaceRef.current?.newTextFile();
    setView("terminal");
  };

  const openWorkspaceFile = () => {
    workspaceRef.current?.openLocalFile();
    setView("terminal");
  };

  const openRemoteWorkspaceFile = () => {
    workspaceRef.current?.openRemoteFile();
    setView("terminal");
  };

  const toggleWorkspaceSplit = () => {
    workspaceRef.current?.toggleSplit();
    setView("terminal");
  };

  const openNetworkTool = (tool: NetTool) => {
    setNetTool(tool);
    setView("network");
    setRailPick("network");
    setSidePanelMode("network");
    setSessionPanelVisible(true);
  };

  const handleToolAction = (action: ToolAction) => {
    switch (action) {
      case "shell-pwsh":
        openShell("pwsh");
        break;
      case "shell-wsl":
        openShell("wsl");
        break;
      case "shell-cmd":
        openShell("cmd");
        break;
      case "new-group":
        setModal("group");
        break;
      case "new-host":
        openQuickHost();
        break;
      case "sftp":
        setView("sftp");
        break;
      case "multiexec":
        setView("sessions");
        break;
      case "find":
        setView("find");
        break;
      case "palette":
        setModal("palette");
        break;
      case "monitor":
        setView("monitor");
        break;
      case "settings":
        setModal("settings");
        break;
    }
  };

  const connectToHost = (host: Host) => {
    workspaceRef.current?.openTerminal({
      hostId: host.id,
      host: host.address,
      username: host.username,
      port: host.port,
      label: host.name,
      authMethod: host.authMethod,
      privateKeyPath: host.privateKeyPath,
    });
    setView("terminal");
  };

  const browsePrivateKey = async () => {
    if (!isTauriApp()) {
      setHostFormError("Private key selection is available in the desktop app.");
      return;
    }
    try {
      const path = await choosePrivateKey({ multiple: false, title: "Select SSH private key" });
      if (typeof path === "string") {
        setPrivateKeyPath(path);
        setHostFormError("");
      }
    } catch (error) {
      setHostFormError(`Could not select private key: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const createHost = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const address = String(form.get("address") || "").trim();
    if (!address) {
      setHostFormError("Enter a host name or IP address.");
      return;
    }
    const port = Number(form.get("port") || 22);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setHostFormError("Port must be between 1 and 65535.");
      return;
    }
    if (authMethod === "privateKey" && !privateKeyPath) {
      setHostFormError("Choose a private key file for this connection.");
      return;
    }
    const password = String(form.get("sshPassword") || "");
    if (authMethod === "password" && savePassword && !password) {
      setHostFormError("Enter a password or turn off secure password saving.");
      return;
    }
    if (authMethod === "password" && savePassword && !isTauriApp()) {
      setHostFormError("Secure password storage is available in the desktop app.");
      return;
    }
    const host: Host = {
      id: crypto.randomUUID(),
      name: String(form.get("name") || "").trim() || address,
      address,
      username: String(form.get("username") || "").trim(),
      port,
      groupId: String(form.get("group") || selectedGroup),
      authMethod,
      ...(authMethod === "privateKey" ? { privateKeyPath } : {}),
    };
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const connectAfterSave = submitter?.value === "connect";
    setHostSaving(true);
    setHostFormError("");
    try {
      if (authMethod === "password" && savePassword && isTauriApp()) {
        await invoke("save_ssh_password", { hostId: host.id, password });
      }
      setHosts((current) => [...current, host]);
      setQuickTarget(address);
      setModal(null);
      setNotice(connectAfterSave ? "Host saved; starting SSH..." : "Host saved");
      if (connectAfterSave) connectToHost(host);
      formElement.reset();
    } catch (error) {
      setHostFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setHostSaving(false);
    }
  };

  const addGroup = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") || "").trim();
    if (!name) return;
    const group = { id: crypto.randomUUID(), name };
    setGroups((current) => [...current, group]);
    setSelectedGroup(group.id);
    setModal(null);
    setNotice("Group created");
  };

  const deleteHost = async (id: string) => {
    const host = hosts.find((item) => item.id === id);
    if (host?.authMethod === "password" && isTauriApp()) {
      try {
        await invoke("delete_ssh_password", { hostId: id });
      } catch (error) {
        setNotice(`Host was not removed: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    setHosts((current) => current.filter((host) => host.id !== id));
    setNotice("Host removed");
  };

  const exportData = () => {
    const blob = new Blob([JSON.stringify({ hosts, groups }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "iridium-hosts.json";
    link.click();
    URL.revokeObjectURL(url);
    setNotice("Configuration exported");
  };

  const importData = async (file: File) => {
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!isRecord(parsed) || !Array.isArray(parsed.hosts) || !Array.isArray(parsed.groups)) {
        throw new Error("Invalid configuration");
      }
      const importedHosts = parsed.hosts.map(normalizeHostProfile);
      if (importedHosts.some((host) => host === null)) throw new Error("Invalid host profile in configuration");
      const importedGroups = parsed.groups.map((value): HostGroup | null => {
        if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
        return { id: value.id, name: value.name };
      });
      if (importedGroups.some((group) => group === null)) throw new Error("Invalid group in configuration");
      const safeHosts = importedHosts.filter((host): host is Host => host !== null);
      const safeGroups = importedGroups.filter((group): group is HostGroup => group !== null);
      setHosts(safeHosts);
      setGroups(safeGroups);
      setSelectedGroup(safeGroups[0]?.id ?? "my-servers");
      setNotice("Configuration imported");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Import failed");
    }
  };

  const railPickIsShowing =
    railPick === "home" ? view === "home"
      : railPick === "editor" ? view === "terminal"
        : railPick === "network" ? view === "network"
        : sessionPanelVisible && sidePanelMode === railPick;
  const activeRail: RailItem | null = railPickIsShowing ? railPick : view === "home" ? "home" : view === "network" ? "network" : null;

  const showMenu = (name: string) => setMenu((current) => current === name ? null : name);
  const toggleSessionPanel = () => setSessionPanelVisible((visible) => !visible);
  const openSessionPanel = () => {
    setSidePanelMode("sessions");
    setSessionPanelVisible(true);
  };
  const toggleToolsPanel = () => {
    if (sessionPanelVisible && sidePanelMode === "tools") {
      setSessionPanelVisible(false);
      return;
    }
    setSidePanelMode("tools");
    setSessionPanelVisible(true);
  };

  const startSessionPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    sessionPanelDrag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: sessionPanelWidth,
    };
  };

  const moveSessionPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = sessionPanelDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setSessionPanelWidth(Math.max(
      MIN_SESSION_PANEL_WIDTH,
      Math.min(MAX_SESSION_PANEL_WIDTH, drag.startWidth + event.clientX - drag.startX),
    ));
  };

  const stopSessionPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (sessionPanelDrag.current?.pointerId !== event.pointerId) return;
    sessionPanelDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const resizeSessionPanelByKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const adjustments: Record<string, number> = { ArrowLeft: -16, ArrowRight: 16 };
    if (event.key === "Home") {
      setSessionPanelWidth(MIN_SESSION_PANEL_WIDTH);
    } else if (event.key === "End") {
      setSessionPanelWidth(MAX_SESSION_PANEL_WIDTH);
    } else if (adjustments[event.key]) {
      setSessionPanelWidth((width) => Math.max(
        MIN_SESSION_PANEL_WIDTH,
        Math.min(MAX_SESSION_PANEL_WIDTH, width + adjustments[event.key]),
      ));
    } else {
      return;
    }
    event.preventDefault();
  };

  const menuItem = (label: string, action: () => void) => (
    <button type="button" role="menuitem" onClick={() => { setMenu(null); action(); }}>{label}</button>
  );
  const renderView = () => {
    if (view === "sftp") {
      return (
        <div className="feature-page">
          <h1>SFTP</h1>
          <p>Local file browser</p>
          <div className="sftp-grid">
            <section><h3>Local</h3><input type="file" multiple /></section>
            <section><h3>Remote</h3><p>Select or save an SSH host first.</p></section>
          </div>
        </div>
      );
    }

    if (view === "monitor") {
      return <div className="feature-page"><h1>Monitor</h1><div className="metric-card"><span>Active sessions</span><strong>{hosts.length ? 1 : 0}</strong></div></div>;
    }

    if (view === "network") {
      return isExtraTool(netTool)
        ? <NetworkExtras tool={netTool} />
        : <NetworkTools tool={netTool} hosts={hosts.map((host) => ({ name: host.name, address: host.address }))} />;
    }

    if (view === "find") {
      return <div className="feature-page"><h1>Find</h1><input className="wide-input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search hosts and sessions..." /></div>;
    }

    if (view === "folders") {
      return <div className="feature-page"><h1>Folders</h1><button className="primary" type="button" onClick={() => setModal("group")}>New group</button></div>;
    }

    if (view === "sessions") {
      return <div className="feature-page"><h1>Sessions</h1><button className="primary" type="button" onClick={openLocalTerminal}>New local terminal</button></div>;
    }

    if (view === "settings") {
      return <div className="feature-page"><h1>Settings</h1><label className="setting-row"><span>Terminal font</span><input defaultValue="Cascadia Mono" /></label><label className="setting-row"><span>Default port</span><input type="number" defaultValue="22" /></label></div>;
    }

    const authLabel = (method: SshAuthMethod) =>
      method === "password" ? "Password" : method === "privateKey" ? "Key file" : "SSH agent / default key";
    const hostRow = (host: Host) => (
      <div className="home-host" key={host.id}>
        <span className="home-host-icon"><Server size={16} /></span>
        <div className="home-host-main">
          <strong>{host.name}</strong>
          <span>{host.username ? `${host.username}@` : ""}{host.address}:{host.port}</span>
        </div>
        <span className="home-host-auth">{authLabel(host.authMethod)}</span>
        <button type="button" className="home-host-connect" onClick={() => connectToHost(host)}>
          <SquareTerminal size={13} />Connect
        </button>
        <button type="button" className="home-host-remove" title="Remove host" aria-label={`Remove ${host.name}`} onClick={() => void deleteHost(host.id)}>
          <X size={14} />
        </button>
      </div>
    );
    const heroTools: { tool: NetTool; icon: LucideIcon; title: string; hint: string }[] = [
      { tool: "scan", icon: ScanLine, title: "Port scan", hint: "Find open ports and the service behind each one" },
      { tool: "ping", icon: Activity, title: "Ping", hint: "Check that a host is up and how fast it answers" },
      { tool: "trace", icon: Route, title: "Traceroute", hint: "See every router between you and a host" },
    ];

    return (
      <main className="home-view">
        <div className="home-content">
          <header className="home-hero">
            <div className="home-hero-copy">
              <span className="home-eyebrow">Your workspace</span>
              <h1>Welcome to Iridium</h1>
              <p>Connect to your servers, edit files and check your network, all from one place.</p>
              <div className="home-hero-actions">
                <button className="primary" type="button" onClick={openQuickHost}><Plus size={15} />New host</button>
                <button className="home-ghost" type="button" onClick={openLocalTerminal}><SquareTerminal size={15} />Local terminal</button>
                <span className="home-hero-divider" aria-hidden="true" />
                {heroTools.map((item) => {
                  const Glyph = item.icon;
                  return (
                    <button className="home-ghost" type="button" key={item.tool} title={item.hint} onClick={() => openNetworkTool(item.tool)}>
                      <Glyph size={15} />{item.title}
                    </button>
                  );
                })}
              </div>
            </div>
            <dl className="home-stats">
              <div><dt>Saved hosts</dt><dd>{hosts.length}</dd></div>
              <div><dt>Groups</dt><dd>{groups.length}</dd></div>
            </dl>
          </header>
          <input ref={fileInputRef} className="hidden" type="file" accept=".json" onChange={(event) => event.target.files?.[0] && void importData(event.target.files[0])} />

          {search.trim() && (
            <section className="home-section">
              <div className="home-section-heading"><div><h2>Search results</h2><p>Saved hosts matching “{search.trim()}”.</p></div></div>
              {filteredHosts.length === 0
                ? <p className="home-group-empty">No saved hosts match your search.</p>
                : <div className="home-hosts">{filteredHosts.map(hostRow)}</div>}
            </section>
          )}

          <section className="home-section">
            <div className="home-section-heading">
              <div><h2>Your groups</h2><p>Keep related server connections together.</p></div>
              <div className="home-toolbar">
                <button type="button" onClick={() => setModal("group")}><Folder size={13} />New group</button>
                <button type="button" onClick={() => fileInputRef.current?.click()}><Upload size={13} />Import</button>
                <button type="button" onClick={exportData}><Download size={13} />Export</button>
              </div>
            </div>
            <div className="groups-grid">
              {groups.map((group) => (
                <button
                  type="button"
                  className={`group-card ${selectedGroup === group.id ? "active" : ""}`}
                  key={group.id}
                  aria-pressed={selectedGroup === group.id}
                  onClick={() => setSelectedGroup(group.id)}
                >
                  <span className="group-icon"><Folder size={20} strokeWidth={1.8} /></span>
                  <span><strong>{group.name}</strong><small>{hosts.filter((host) => host.groupId === group.id).length} hosts</small></span>
                </button>
              ))}
            </div>
          </section>

          {hosts.length === 0 && (
            <section className="home-empty">
              <span className="home-empty-icon"><Server size={16} /></span>
              <div><strong>No hosts saved yet</strong><span>Add your first host to start an SSH session.</span></div>
              <button type="button" onClick={openQuickHost}><Plus size={13} />Add host</button>
            </section>
          )}
        </div>
      </main>
    );
  };

  return (
    <main
      className={sessionPanelVisible ? "app-shell" : "app-shell session-panel-hidden"}
      style={shellStyle}
    >
      <aside className="side-rail" aria-label="Primary navigation">
        <button
          className="panel-toggle"
          type="button"
          title={sessionPanelVisible ? "Hide side panel" : "Show side panel"}
          aria-label={sessionPanelVisible ? "Hide side panel" : "Show side panel"}
          aria-expanded={sessionPanelVisible}
          onClick={toggleSessionPanel}
        >
          <span className="icon" aria-hidden="true">
            {sessionPanelVisible ? <PanelLeftClose size={17} strokeWidth={1.8} /> : <PanelLeftOpen size={17} strokeWidth={1.8} />}
          </span>
        </button>
        <button className={activeRail === "home" ? "active" : ""} type="button" title="Home" aria-label="Home" aria-pressed={activeRail === "home"} onClick={() => { setRailPick("home"); setView("home"); }}><Icon name="home" /></button>
        <button
          className={activeRail === "editor" ? "active" : ""}
          type="button"
          title="Text Editor"
          aria-label="Open text editor"
          aria-pressed={activeRail === "editor"}
          onClick={() => { setRailPick("editor"); openTextEditor(); }}
        >
          <Icon name="file" />
        </button>
        <button
          className={activeRail === "network" ? "active" : ""}
          type="button"
          title="Network Tools"
          aria-label="Open Network Tools: port scan, ping, traceroute"
          aria-pressed={activeRail === "network"}
          onClick={() => {
            setRailPick("network");
            setView("network");
            if (sessionPanelVisible && sidePanelMode === "network" && view === "network") {
              setSessionPanelVisible(false);
            } else {
              setSidePanelMode("network");
              setSessionPanelVisible(true);
            }
          }}
        >
          <Icon name="network" />
        </button>
        <button
          className={activeRail === "sessions" ? "active" : ""}
          type="button"
          title="Session browser"
          aria-label="Open session browser"
          aria-pressed={activeRail === "sessions"}
          onClick={() => { setRailPick("sessions"); openSessionPanel(); }}
        >
          <Icon name="sessions" />
        </button>
        <button
          className={activeRail === "tools" ? "active" : ""}
          type="button"
          title="Tools"
          aria-label="Open Tools panel"
          aria-pressed={activeRail === "tools"}
          onClick={() => { setRailPick("tools"); toggleToolsPanel(); }}
        >
          <Icon name="tools" />
        </button>
      </aside>

      {sessionPanelVisible && (
        <>
          <aside
            className={sidePanelMode === "sessions" ? "session-panel" : "session-panel tools-panel"}
            aria-label={sidePanelMode === "tools" ? "Tools panel" : sidePanelMode === "network" ? "Network Tools panel" : "Session browser"}
          >
            {sidePanelMode === "network" ? (
              <div className="tools-panel-content network-panel-content">
                <header className="tools-panel-header">
                  <div>
                    <span className="tools-panel-kicker">DIAGNOSTICS</span>
                    <h2>Network Tools</h2>
                    <p>Check a host before you connect to it.</p>
                  </div>
                  <button className="icon-button" type="button" title="Close panel" aria-label="Close Network Tools panel" onClick={() => setSessionPanelVisible(false)}>
                    <Icon name="close" />
                  </button>
                </header>
                <div className="tools-panel-list">
                  {NET_GROUPS.map((group) => (
                    <section className="tools-category" key={group}>
                      <h3>{group}</h3>
                      {NET_TOOLS.filter((item) => item.group === group).map((item) => {
                        const Glyph = item.icon;
                        const selected = view === "network" && netTool === item.id;
                        return (
                          <button
                            className={`tools-panel-action${selected ? " active" : ""}`}
                            type="button"
                            key={item.id}
                            aria-pressed={selected}
                            onClick={() => openNetworkTool(item.id)}
                          >
                            <span className="tool-icon"><Glyph size={14} strokeWidth={1.8} /></span>
                            <span className="tool-copy"><strong>{item.label}</strong><small>{item.short}</small></span>
                          </button>
                        );
                      })}
                    </section>
                  ))}
                </div>
              </div>
            ) : sidePanelMode === "tools" ? (
              <div className="tools-panel-content">
                <header className="tools-panel-header">
                  <div>
                    <span className="tools-panel-kicker">WORKSPACE</span>
                    <h2>Tools</h2>
                    <p>Quick access to your Iridium features.</p>
                  </div>
                  <button className="icon-button" type="button" title="Close panel" aria-label="Close Tools panel" onClick={() => setSessionPanelVisible(false)}>
                    <Icon name="close" />
                  </button>
                </header>
                <label className="panel-search tools-panel-search">
                  <Icon name="search" />
                  <input aria-label="Search tools" value={toolSearch} onChange={(event) => setToolSearch(event.target.value)} placeholder="Search tools..." />
                </label>
                <div className="tools-panel-list">
                  {TOOL_CATEGORIES.map((category) => {
                    const categoryTools = filteredTools.filter((tool) => tool.category === category);
                    if (categoryTools.length === 0) return null;
                    return (
                      <section className="tools-category" key={category}>
                        <h3>{category}</h3>
                        {categoryTools.map((tool) => (
                          <button className="tools-panel-action" type="button" key={tool.id} title={tool.description} onClick={() => handleToolAction(tool.id)}>
                            <span className="tool-icon"><Icon name={tool.icon} /></span>
                            <span className="tool-copy"><strong>{tool.label}</strong><small>{tool.description}</small></span>
                          </button>
                        ))}
                      </section>
                    );
                  })}
                  {filteredTools.length === 0 && <p className="tools-empty">No tools match “{toolSearch}”.</p>}
                </div>
              </div>
            ) : (
              <>
                <div className="panel-search"><Icon name="search" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter sessions..." /></div>
                <div className="session-heading">
                  <strong>SAVED HOSTS</strong>
                  <button className="session-new-host" type="button" title="Add a new host" onClick={openQuickHost}>
                    <Icon name="add" /><span>New host</span>
                  </button>
                </div>
                <div className="session-folder">
                  <button type="button" onClick={() => setView("home")}><Icon name="chevron" /><Icon name="folder" /><strong>My Servers</strong></button>
                </div>
                {filteredHosts.map((host) => (
                  <button className="saved-host" type="button" key={host.id} onClick={() => connectToHost(host)}>
                    <Icon name="terminal" /><span>{host.name}</span>
                  </button>
                ))}
              </>
            )}
          </aside>
          <div
            className="session-panel-resizer"
            role="separator"
            aria-label="Resize session browser"
            aria-orientation="vertical"
            aria-valuemin={MIN_SESSION_PANEL_WIDTH}
            aria-valuemax={MAX_SESSION_PANEL_WIDTH}
            aria-valuenow={sessionPanelWidth}
            tabIndex={0}
            onPointerDown={startSessionPanelResize}
            onPointerMove={moveSessionPanelResize}
            onPointerUp={stopSessionPanelResize}
            onPointerCancel={stopSessionPanelResize}
            onLostPointerCapture={stopSessionPanelResize}
            onKeyDown={resizeSessionPanelByKey}
            onDoubleClick={() => setSessionPanelWidth(DEFAULT_SESSION_PANEL_WIDTH)}
          />
        </>
      )}

      <section className="workspace">
        <nav className="top-menu" aria-label="Application menu">
          <div className="top-menu-start">
            {["Terminal", "View", "Help"].map((label) => (
              <div className="menu-wrap" key={label}>
                <button type="button" onClick={() => showMenu(label)}>{label}</button>
                {menu === label && (
                  <div className="dropdown" role="menu">
                    {label === "Terminal" && menuItem("New local terminal", openLocalTerminal)}
                    {label === "View" && <>
                      {menuItem("Home", () => setView("home"))}
                      {menuItem(sessionPanelVisible ? "Hide side panel" : "Show side panel", toggleSessionPanel)}
                    </>}
                    {label === "Help" && menuItem("About Iridium", () => setNotice("Iridium 0.1.0"))}
                  </div>
                )}
              </div>
            ))}
          </div>
          <label className="top-menu-search">
            <Icon name="search" />
            <input
              aria-label="Search saved hosts"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search saved hosts..."
            />
          </label>
          <div className="top-menu-actions" aria-label="Workspace actions">
            <button type="button" title="New local terminal" aria-label="New local terminal" onClick={openLocalTerminal}>
              <SquareTerminal /><span>Terminal</span>
            </button>
            <button type="button" title="New text file" aria-label="New text file" onClick={openTextEditor}>
              <FilePlus2 /><span>New file</span>
            </button>
            <button type="button" title="Open local file" aria-label="Open local file" onClick={openWorkspaceFile}>
              <FileCode /><span>Open file</span>
            </button>
            <button type="button" title="Open remote text file" aria-label="Open remote text file" onClick={openRemoteWorkspaceFile}>
              <Server /><span>Remote</span>
            </button>
            <button
              className={workspaceSplit ? "selected" : ""}
              type="button"
              title={workspaceSplit ? "Hide right pane" : "Split right"}
              aria-label={workspaceSplit ? "Hide right pane" : "Split right"}
              aria-pressed={workspaceSplit}
              onClick={toggleWorkspaceSplit}
            >
              <Columns2 /><span>{workspaceSplit ? "Unsplit" : "Split"}</span>
            </button>
          </div>
        </nav>

        <div className={view === "terminal" ? "workspace-tabbed-root" : "workspace-tabbed-root workspace-tabbed-root-hidden"}>
          <WorkspaceView
            ref={workspaceRef}
            appearance={appearance}
            hosts={hosts.map((host): WorkspaceHost => ({
              id: host.id,
              name: host.name,
              address: host.address,
              username: host.username,
              port: host.port,
              authMethod: host.authMethod,
              privateKeyPath: host.privateKeyPath,
            }))}
            visible={view === "terminal"}
            onSplitChange={setWorkspaceSplit}
            onAddHost={openQuickHost}
            onActivate={() => setView("terminal")}
            onNotice={setNotice}
          />
        </div>
        {view !== "terminal" && renderView()}
      </section>

      {modal === "host" && (
        <Modal title="New SSH connection" className="connection-modal" onClose={() => !hostSaving && setModal(null)}>
          <form className="form-grid connection-form" onSubmit={(event) => void createHost(event)}>
            <div className="connection-intro">
              <span>CONNECTION PROFILE</span>
              <p>Save a host and choose how Iridium should authenticate.</p>
            </div>
            <section className="connection-form-section" aria-label="Connection details">
              <h3>Connection</h3>
              <label>Host name<input name="name" defaultValue={quickTarget} placeholder="Production server" /></label>
              <label>Host or IP address<input name="address" defaultValue={quickTarget} placeholder="server.example.com" required /></label>
              <div className="form-row connection-details-row">
                <label>Username<input name="username" placeholder="root" autoComplete="off" /></label>
                <label>Port<input name="port" type="number" min="1" max="65535" defaultValue="22" required /></label>
              </div>
              <label>Group<select name="group" defaultValue={selectedGroup}>{groups.map((group) => <option value={group.id} key={group.id}>{group.name}</option>)}</select></label>
            </section>
            <section className="connection-form-section" aria-label="Authentication settings">
              <h3>Authentication</h3>
              <label>Method
                <select
                  name="authMethod"
                  value={authMethod}
                  onChange={(event) => {
                    setAuthMethod(event.target.value as SshAuthMethod);
                    setHostFormError("");
                  }}
                >
                  <option value="agent">SSH agent / default key</option>
                  <option value="password">Password</option>
                  <option value="privateKey">Private key file</option>
                </select>
              </label>
              {authMethod === "privateKey" && (
                <div className="private-key-control">
                  <label>Private key file<input value={privateKeyPath} readOnly placeholder="Choose a key file..." /></label>
                  <button type="button" onClick={() => void browsePrivateKey()}>Browse</button>
                  <small>Key passphrases are entered in the terminal or handled by ssh-agent.</small>
                </div>
              )}
              {authMethod === "password" && (
                <>
                  <label>Password
                    <input
                      name="sshPassword"
                      type="password"
                      autoComplete="off"
                      placeholder="Enter SSH password"
                      required={savePassword}
                      disabled={!savePassword}
                    />
                  </label>
                  <label className="remember-password">
                    <input
                      name="savePassword"
                      type="checkbox"
                      checked={savePassword}
                      onChange={(event) => setSavePassword(event.target.checked)}
                    />
                    <span>Remember in the system credential store</span>
                  </label>
                  <small className="connection-help">
                    {savePassword
                      ? "Saved only in the system credential store, never in profiles or exports."
                      : "Iridium will prompt in the terminal each time; the password will not be saved."}
                  </small>
                </>
              )}
            </section>
            {hostFormError && <p className="connection-form-error" role="alert">{hostFormError}</p>}
            <div className="modal-actions">
              <button type="button" disabled={hostSaving} onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" value="save" disabled={hostSaving}>Save host</button>
              <button className="primary" type="submit" value="connect" disabled={hostSaving}>
                {hostSaving ? "Saving..." : "Save & Connect"}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {modal === "group" && (
        <Modal title="New group" onClose={() => setModal(null)}>
          <form className="form-grid" onSubmit={addGroup}>
            <label>Name<input name="name" placeholder="My Servers" required /></label>
            <div className="modal-actions"><button type="button" onClick={() => setModal(null)}>Cancel</button><button className="primary" type="submit">Create</button></div>
          </form>
        </Modal>
      )}
      {modal === "palette" && (
        <Modal title="Command palette" onClose={() => setModal(null)}>
          <input className="wide-input" autoFocus placeholder="Type a command..." />
          <div className="palette-list"><button type="button" onClick={() => { setModal(null); openLocalTerminal(); }}>New local terminal</button><button type="button" onClick={() => { setModal(null); setView("sftp"); }}>Open SFTP</button><button type="button" onClick={() => { setModal(null); setModal("host"); }}>New host</button></div>
        </Modal>
      )}
      {modal === "settings" && (
        <Modal title="Appearance" className="appearance-modal" onClose={() => setModal(null)}>
          <div className="appearance-content">
            <header className="appearance-intro">
              <span className="appearance-intro-icon"><Palette size={19} /></span>
              <div>
                <span className="appearance-eyebrow">PERSONALIZE YOUR WORKSPACE</span>
                <h3>Make Iridium yours</h3>
                <p>Choose a color mood and the fonts you like. Changes preview instantly.</p>
              </div>
            </header>
            <div className="appearance-layout">
              <div className="appearance-controls">
                <section className="appearance-section">
                  <div className="appearance-section-heading">
                    <div><h4>Color theme</h4><p>Pick a starting palette</p></div>
                    <span>{selectedTheme.label}</span>
                  </div>
                  <div className="theme-grid">
                    {THEME_PRESETS.map((theme) => (
                      <button
                        className={`theme-card ${appearance.theme === theme.id ? "selected" : ""}`}
                        type="button"
                        key={theme.id}
                        aria-pressed={appearance.theme === theme.id}
                        onClick={() => selectTheme(theme.id)}
                      >
                        <span className="theme-card-swatch" style={{ background: theme.workspace }}>
                          <i style={{ background: theme.accent }} />
                          <i style={{ background: theme.panel }} />
                          <i style={{ background: theme.surfaceRaised }} />
                        </span>
                        <span className="theme-card-copy">
                          <strong>{theme.label}</strong>
                          <small>{theme.description}</small>
                        </span>
                        {appearance.theme === theme.id && <span className="theme-card-check"><Check size={12} /></span>}
                      </button>
                    ))}
                  </div>
                  <label className="accent-color-row">
                    <span className="accent-color-copy">
                      <strong>Accent color</strong>
                      <small>Buttons, focus rings, cursor and selection</small>
                    </span>
                    <span className="accent-color-control">
                      <input
                        type="color"
                        aria-label="Choose custom accent color"
                        value={appearance.accentColor}
                        onChange={(event) => updateAccentColor(event.target.value)}
                      />
                      <output>{appearance.accentColor.toUpperCase()}</output>
                    </span>
                  </label>
                </section>

                <section className="appearance-section fonts-section">
                  <div className="appearance-section-heading">
                    <div className="appearance-heading-with-icon"><Type size={15} /><div><h4>Fonts</h4><p>Interface and coding typography</p></div></div>
                  </div>
                  <div className="appearance-font-grid">
                    <label className="appearance-field">
                      <span>Interface font</span>
                      <select
                        value={appearance.uiFont}
                        onChange={(event) => setAppearance((current) => ({ ...current, uiFont: event.target.value as UiFontId }))}
                      >
                        {UI_FONT_OPTIONS.map((font) => <option value={font.id} key={font.id}>{font.label}</option>)}
                      </select>
                    </label>
                    <label className="appearance-field">
                      <span>Code font</span>
                      <select
                        value={appearance.codeFont}
                        onChange={(event) => setAppearance((current) => ({ ...current, codeFont: event.target.value as CodeFontId }))}
                      >
                        {CODE_FONT_OPTIONS.map((font) => <option value={font.id} key={font.id}>{font.label}</option>)}
                      </select>
                    </label>
                    {appearance.uiFont === "custom" && (
                      <label className="appearance-field custom-font-field">
                        <span>Custom interface font name</span>
                        <input
                          value={appearance.customUiFont}
                          maxLength={80}
                          placeholder="e.g. Aptos"
                          onChange={(event) => setAppearance((current) => ({ ...current, customUiFont: event.target.value }))}
                        />
                      </label>
                    )}
                    {appearance.codeFont === "custom" && (
                      <label className="appearance-field custom-font-field">
                        <span>Custom code font name</span>
                        <input
                          value={appearance.customCodeFont}
                          maxLength={80}
                          placeholder="e.g. IBM Plex Mono"
                          onChange={(event) => setAppearance((current) => ({ ...current, customCodeFont: event.target.value }))}
                        />
                      </label>
                    )}
                    <label className="appearance-field font-size-field">
                      <span>Code font size</span>
                      <select
                        value={appearance.codeFontSize}
                        onChange={(event) => setAppearance((current) => ({ ...current, codeFontSize: Number(event.target.value) }))}
                      >
                        {[12, 13, 14, 15, 16, 18].map((size) => <option value={size} key={size}>{size}px</option>)}
                      </select>
                    </label>
                  </div>
                </section>
              </div>

              <aside className="appearance-preview">
                <div className="appearance-preview-heading">
                  <span>LIVE PREVIEW</span>
                  <span className="preview-live-indicator"><i /> Live</span>
                </div>
                <div className="preview-window">
                  <div className="preview-window-bar">
                    <span className="preview-window-dots"><i /><i /><i /></span>
                    <span>Iridium · Terminal</span>
                    <SquareTerminal size={14} />
                  </div>
                  <div className="preview-window-body">
                    <span className="preview-terminal-label">CONNECTED SESSION</span>
                    <div className="preview-command" style={{ fontFamily: resolveCodeFont(appearance), fontSize: `${appearance.codeFontSize}px` }}>
                      <b>&gt;</b> ssh user@server
                    </div>
                    <p style={{ fontFamily: resolveUiFont(appearance) }}>Your workspace, your style.</p>
                    <button type="button" className="preview-connect-button">Connect</button>
                  </div>
                </div>
                <div className="appearance-preview-note">
                  <span className="preview-accent-dot" />
                  {selectedTheme.label} <span>·</span> {appearance.accentColor.toUpperCase()}
                </div>
              </aside>
            </div>
            <footer className="appearance-footer">
              <button className="appearance-reset" type="button" onClick={resetAppearance}><RotateCcw size={14} />Reset to defaults</button>
              <span>Saved automatically on this device</span>
              <button className="primary" type="button" onClick={() => setModal(null)}>Done</button>
            </footer>
          </div>
        </Modal>
      )}
      {notice && <div className="toast" role="status">{notice}</div>}
    </main>
  );
}

function App() {
  return <MainApp />;
}

export default App;
