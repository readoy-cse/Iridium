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
  Cable,
  Check,
  ChevronDown,
  ChevronsUpDown,
  Columns2,
  Command,
  Download,
  FileCode,
  FilePlus2,
  Files,
  Folder,
  GitBranch,
  Globe,
  Grid2X2,
  House,
  List,
  ExternalLink,
  Monitor,
  Minus,
  Maximize2,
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
  TerminalSquare,
  type LucideIcon,
} from "lucide-react";
import "./App.css";
import { WorkspaceView, type WorkspaceViewHandle } from "./WorkspaceView";
import type { LocalShell } from "./TerminalView";
import type { WorkspaceHost } from "./workspaceTypes";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { NET_GROUPS, NET_TOOLS, type NetTool } from "./netShared";
import { HostDialog, type HostFormValues } from "./HostDialog";
import { CommandPalette, type PaletteCommand } from "./CommandPalette";
import { MultiExec } from "./MultiExec";
import { TerminalSettings, type ShellInfo } from "./TerminalSettings";
import type { OpenTerminalInfo } from "./WorkspaceView";
import type { PageId } from "./workspaceTypes";

const NO_SFTP_REQUEST = { hostId: "", nonce: 0 };
import { open as choosePrivateKey } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FileExplorer } from "./FileExplorer";
import { SftpPage } from "./SftpPage";
import { HostOsIcon } from "./HostOsIcon";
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
  protocol: "ssh" | "telnet";
  authMethod: SshAuthMethod;
  privateKeyPath?: string;
  /** Detected operating system id (e.g. "ubuntu"), filled after the first SSH connect. */
  os?: string;
};

type HostGroup = {
  id: string;
  name: string;
};

type SidePanelMode = "sessions" | "tools" | "network" | "explorer";
type RailItem = "home" | "editor" | "explorer" | "network" | "sessions" | "tools";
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
const COLLAPSE_BELOW_WIDTH = 110;
const noop = () => undefined;
const MAX_SESSION_PANEL_WIDTH = 600;
const DEFAULT_SESSION_PANEL_WIDTH = 300;
const TOOL_CATEGORIES = ["Workspace", "Connections", "Utilities"] as const;
const TOOL_ACTIONS: { id: ToolAction; label: string; icon: string; description: string; category: typeof TOOL_CATEGORIES[number] }[] = [
  { id: "shell-pwsh", label: "PowerShell", icon: "terminal", description: "Open a PowerShell terminal", category: "Workspace" },
  { id: "shell-wsl", label: "WSL", icon: "terminal", description: "Open a WSL terminal", category: "Workspace" },
  { id: "shell-cmd", label: "Command Prompt", icon: "terminal", description: "Open a CMD terminal", category: "Workspace" },
  { id: "multiexec", label: "MultiExec", icon: "grid", description: "Run one command on several terminals", category: "Workspace" },
  { id: "palette", label: "Palette", icon: "palette", description: "Find and run commands (Win+Space)", category: "Workspace" },
  { id: "new-host", label: "Quick", icon: "quick", description: "Connect to a host", category: "Connections" },
  { id: "new-group", label: "Folder", icon: "folder", description: "Organize saved hosts", category: "Connections" },
  { id: "sftp", label: "SFTP", icon: "sftp", description: "Browse and transfer files", category: "Connections" },
  { id: "find", label: "Find", icon: "search", description: "Search saved hosts", category: "Utilities" },
  { id: "monitor", label: "Monitor", icon: "monitor", description: "View session status", category: "Utilities" },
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

function openExternalLink(url: string) {
  if (isTauriApp()) {
    void openUrl(url).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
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
      : value.protocol === "telnet" ? 23 : 22,
    groupId: typeof value.groupId === "string" && value.groupId ? value.groupId : "my-servers",
    protocol: value.protocol === "telnet" ? "telnet" : "ssh",
    authMethod,
    ...(privateKeyPath ? { privateKeyPath } : {}),
    ...(typeof value.os === "string" && /^[a-z0-9_-]{1,32}$/.test(value.os) ? { os: value.os } : {}),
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
  const [activePage, setActivePage] = useState<PageId | null>(null);
  const [activeNetTool, setActiveNetTool] = useState<NetTool | null>(null);
  const [collapsing, setCollapsing] = useState(false);
  const [shells, setShells] = useState<ShellInfo[]>([]);
  const [settingsTab, setSettingsTab] = useState<"appearance" | "terminal" | "copyright">("appearance");
  const [multiTerminals, setMultiTerminals] = useState<OpenTerminalInfo[]>([]);
  const homeOpened = useRef(false);
  const [sessionPanelVisible, setSessionPanelVisible] = useState(() => window.innerWidth > 520);
  const [sidePanelMode, setSidePanelMode] = useState<SidePanelMode>("sessions");
  const [railPick, setRailPick] = useState<RailItem>("home");
  const [workspaceSplit, setWorkspaceSplit] = useState(false);
  const [sessionPanelWidth, setSessionPanelWidth] = useState(() =>
    window.innerWidth <= 640 ? MIN_SESSION_PANEL_WIDTH : window.innerWidth <= 900 ? 240 : DEFAULT_SESSION_PANEL_WIDTH,
  );
  const [hosts, setHosts] = useState<Host[]>(readStoredHosts);
  const [groups, setGroups] = useState<HostGroup[]>(() =>
    readStored(STORAGE_GROUPS, [{ id: "my-servers", name: "My Servers" }]),
  );
  const [appearance, setAppearance] = useState<AppearanceSettings>(() =>
    normalizeAppearance(readStored<unknown>(APPEARANCE_STORAGE_KEY, DEFAULT_APPEARANCE)),
  );
  const [selectedGroup, setSelectedGroup] = useState("my-servers");
  const [expandedGroups, setExpandedGroups] = useState<string[]>(["my-servers"]);
  const [search, setSearch] = useState("");
  const [quickTarget, setQuickTarget] = useState("");
  const [modal, setModal] = useState<"host" | "group" | "palette" | "settings" | "multiexec" | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [workspaceFolder, setWorkspaceFolder] = useState<string | null>(() => {
    try { return localStorage.getItem("iridium.workspaceFolder"); } catch { return null; }
  });
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [toolSearch, setToolSearch] = useState("");
  const [hostDragTarget, setHostDragTarget] = useState<{ hostId?: string; groupId?: string } | null>(null);
  const hostJustDragged = useRef(false);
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

  // Win+Space is swallowed by Windows before the page sees it; the native hook sends this event instead.
  useEffect(() => {
    if (!isTauriApp()) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen("open-palette", () => setModal((current) => (current === "palette" ? null : current === null ? "palette" : current)))
      .then((fn) => { if (cancelled) fn(); else unlisten = fn; });
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    if (!isTauriApp()) return;
    invoke<ShellInfo[]>("list_shells").then(setShells).catch(() => setShells([]));
  }, []);

  useEffect(() => {
    if (homeOpened.current) return;
    homeOpened.current = true;
    workspaceRef.current?.openPage("home");
  }, []);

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
    setModal("host");
  };

  const openShell = (shell?: LocalShell) => {
    workspaceRef.current?.openTerminal(undefined, shell);
  };

  const openLocalTerminal = () => openShell();

  const terminalDirectory = () => {
    if (workspaceFolder) return workspaceFolder;
    if (activeFilePath) {
      const normalized = activeFilePath.replace(/[\\/]+$/, "");
      const separator = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
      return separator > 0 ? normalized.slice(0, separator) : null;
    }
    return null;
  };

  const openTerminalInFolder = () => {
    const directory = terminalDirectory();
    workspaceRef.current?.openTerminal(undefined, undefined, directory ?? undefined);
  };

  const openTextEditor = () => {
    workspaceRef.current?.newTextFile();
  };

  const openWorkspaceFile = () => {
    workspaceRef.current?.openLocalFile();
  };

  const openRemoteWorkspaceFile = () => {
    workspaceRef.current?.openRemoteFile();
  };

  const toggleWorkspaceSplit = () => {
    workspaceRef.current?.toggleSplit();
  };

  const showExplorer = () => {
    setRailPick("explorer");
    setSidePanelMode("explorer");
    setSessionPanelVisible(true);
  };

  const setFolder = (path: string | null) => {
    setWorkspaceFolder(path);
    try {
      if (path) localStorage.setItem("iridium.workspaceFolder", path);
      else localStorage.removeItem("iridium.workspaceFolder");
    } catch { /* storage unavailable */ }
    if (path) showExplorer();
  };

  const openFolderDialog = async () => {
    if (!("__TAURI_INTERNALS__" in window)) {
      setNotice("Opening folders is available in the desktop app.");
      return;
    }
    try {
      const picked = await choosePrivateKey({ directory: true, multiple: false, title: "Open folder" });
      if (typeof picked === "string") setFolder(picked);
    } catch (reason) {
      setNotice(`Could not open folder: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  };

  const openDroppedPaths = async (paths: string[]) => {
    let folderOpened = false;
    for (const path of paths) {
      const kind = await invoke<string>("path_kind", { path });
      if (kind === "dir" && !folderOpened) {
        setFolder(path);
        folderOpened = true;
      } else if (kind === "file") {
        workspaceRef.current?.openFilePath(path);
      }
    }
  };
  const openDroppedPathsRef = useRef(openDroppedPaths);
  openDroppedPathsRef.current = openDroppedPaths;

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "enter" || payload.type === "over") setDropActive(true);
      else if (payload.type === "leave") setDropActive(false);
      else if (payload.type === "drop") {
        setDropActive(false);
        // Drops onto the SFTP page are uploads, handled there.
        const ratio = window.devicePixelRatio || 1;
        if (document.elementFromPoint(payload.position.x / ratio, payload.position.y / ratio)?.closest(".sftp-page")) return;
        void openDroppedPathsRef.current(payload.paths).catch((reason) => setNotice(String(reason)));
      }
    }).then((fn) => { if (cancelled) fn(); else unlisten = fn; });
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if ((event.metaKey && event.code === "Space") || ((event.ctrlKey || event.metaKey) && event.shiftKey && key === "p")) {
        event.preventDefault();
        setModal((current) => (current === "palette" ? null : current === null ? "palette" : current));
      } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === "e") {
        event.preventDefault();
        if (sessionPanelVisible && sidePanelMode === "explorer") setSessionPanelVisible(false);
        else showExplorer();
      } else if ((event.ctrlKey || event.metaKey) && (event.code === "Backquote" || event.key === "`" || event.key === "~")) {
        event.preventDefault();
        openTerminalInFolder();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const openNetworkTool = (tool: NetTool) => {
    workspaceRef.current?.openNetworkTool(tool);
    setRailPick("network");
    setSidePanelMode("network");
    setSessionPanelVisible(true);
  };

  const openSettings = () => {
    setSettingsTab("appearance");
    setModal("settings");
  };

  const updateAppearance = (update: Partial<AppearanceSettings>) => setAppearance((current) => ({ ...current, ...update }));

  const openPage = (page: PageId) => workspaceRef.current?.openPage(page);

  const openMultiExec = () => {
    setMultiTerminals(workspaceRef.current?.listTerminals() ?? []);
    setModal("multiexec");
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
        openPage("sftp");
        break;
      case "multiexec":
        openMultiExec();
        break;
      case "find":
        openPage("find");
        break;
      case "palette":
        setModal("palette");
        break;
      case "monitor":
        openPage("monitor");
        break;
      case "settings":
        openSettings();
        break;
    }
  };

  // After the first SSH connect, learn the server's OS in the background (for the host icon).
  const osProbed = useRef(new Set<string>());
  const detectHostOs = (hostId: string) => {
    const host = hosts.find((item) => item.id === hostId);
    if (!host || host.protocol !== "ssh" || host.os || osProbed.current.has(hostId) || !isTauriApp()) return;
    osProbed.current.add(hostId);
    invoke<string>("detect_host_os", {
      host: host.address,
      username: host.username,
      port: host.port,
      hostId: host.id,
      authMethod: host.authMethod,
      privateKeyPath: host.privateKeyPath ?? null,
    })
      .then((os) => setHosts((current) => current.map((item) => (item.id === hostId ? { ...item, os } : item))))
      .catch(() => undefined);
  };

  const connectToHost = (host: Host) => {
    workspaceRef.current?.openTerminal({
      hostId: host.id,
      host: host.address,
      username: host.username,
      port: host.port,
      label: host.name,
      protocol: host.protocol,
      authMethod: host.authMethod,
      privateKeyPath: host.privateKeyPath,
    });
  };

  const saveHost = async (values: HostFormValues): Promise<string | null> => {
    const host: Host = {
      id: crypto.randomUUID(),
      name: values.name,
      address: values.address,
      username: values.username,
      port: values.port,
      groupId: values.groupId,
      protocol: values.protocol,
      authMethod: values.authMethod,
      ...(values.authMethod === "privateKey" && values.privateKeyPath ? { privateKeyPath: values.privateKeyPath } : {}),
    };
    try {
      if (host.protocol === "ssh" && host.authMethod === "password" && values.savePassword && isTauriApp()) {
        await invoke("save_ssh_password", { hostId: host.id, password: values.password });
      }
      setHosts((current) => [...current, host]);
      setModal(null);
      setNotice(values.connect ? `Host saved; starting ${host.protocol === "telnet" ? "Telnet" : "SSH"}...` : "Host saved");
      if (values.connect) connectToHost(host);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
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

  const toggleGroup = (groupId: string) => {
    setExpandedGroups((current) =>
      current.includes(groupId)
        ? current.filter((id) => id !== groupId)
        : [...current, groupId],
    );
  };

  const moveHostToGroup = (hostId: string, groupId: string) => {
    setHosts((current) => current.map((host) => (
      host.id === hostId ? { ...host, groupId } : host
    )));
  };

  const moveHostBefore = (hostId: string, targetHostId: string) => {
    setHosts((current) => {
      const moving = current.find((host) => host.id === hostId);
      const target = current.find((host) => host.id === targetHostId);
      if (!moving || !target || moving.id === target.id) return current;
      const targetGroupId = target.groupId;
      const remaining = current.filter((host) => host.id !== hostId);
      const targetIndex = remaining.findIndex((host) => host.id === targetHostId);
      const moved = { ...moving, groupId: targetGroupId };
      const next = [...remaining];
      next.splice(targetIndex < 0 ? next.length : targetIndex, 0, moved);
      return next;
    });
  };

  const startSessionHostDrag = (event: ReactPointerEvent<HTMLButtonElement>, host: Host) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let target: { hostId?: string; groupId?: string } | null = null;

    const onMove = (move: PointerEvent) => {
      if (!active && Math.hypot(move.clientX - startX, move.clientY - startY) < 6) return;
      active = true;
      const element = document.elementFromPoint(move.clientX, move.clientY) as HTMLElement | null;
      const hostElement = element?.closest<HTMLElement>("[data-session-host-id]");
      const groupElement = element?.closest<HTMLElement>("[data-session-group-id]");
      target = hostElement?.dataset.sessionHostId
        ? { hostId: hostElement.dataset.sessionHostId }
        : groupElement?.dataset.sessionGroupId
          ? { groupId: groupElement.dataset.sessionGroupId }
          : null;
      setHostDragTarget(target);
    };

    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (active) {
        hostJustDragged.current = true;
        window.setTimeout(() => { hostJustDragged.current = false; }, 0);
        const droppedTarget = target;
        if (droppedTarget?.hostId) moveHostBefore(host.id, droppedTarget.hostId);
        else if (droppedTarget?.groupId) {
          const groupId = droppedTarget.groupId;
          moveHostToGroup(host.id, groupId);
          setSelectedGroup(groupId);
          setExpandedGroups((current) => current.includes(groupId) ? current : [...current, groupId]);
        }
      }
      setHostDragTarget(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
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
    railPick === "home" ? activePage === "home"
      : railPick === "editor" ? false
        : sessionPanelVisible && sidePanelMode === railPick;
  const activeRail: RailItem | null = railPickIsShowing ? railPick : activePage === "home" ? "home" : activeNetTool ? "network" : null;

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
    const wanted = drag.startWidth + event.clientX - drag.startX;
    if (wanted < COLLAPSE_BELOW_WIDTH) {
      // Dragging the divider all the way in hides the panel, like VS Code.
      sessionPanelDrag.current = null;
      setCollapsing(false);
      setSessionPanelVisible(false);
      return;
    }
    setCollapsing(wanted < MIN_SESSION_PANEL_WIDTH);
    setSessionPanelWidth(Math.max(MIN_SESSION_PANEL_WIDTH, Math.min(MAX_SESSION_PANEL_WIDTH, wanted)));
  };

  const stopSessionPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    setCollapsing(false);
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
  const paletteCommands: PaletteCommand[] = [
    { id: "term", group: "Terminal", label: "New local terminal", icon: SquareTerminal, keywords: "shell", run: openLocalTerminal },
    { id: "pwsh", group: "Terminal", label: "New PowerShell terminal", icon: SquareTerminal, run: () => openShell("pwsh") },
    { id: "wsl", group: "Terminal", label: "New WSL terminal", icon: SquareTerminal, run: () => openShell("wsl") },
    { id: "cmd", group: "Terminal", label: "New Command Prompt terminal", icon: SquareTerminal, run: () => openShell("cmd") },
    { id: "multiexec", group: "Terminal", label: "MultiExec: run a command on several terminals", icon: TerminalSquare, keywords: "broadcast many sessions", run: openMultiExec },
    { id: "host", group: "Connections", label: "New host (SSH or Telnet)", icon: Plus, keywords: "connection server", run: openQuickHost },
    { id: "group", group: "Connections", label: "New group", icon: Folder, keywords: "folder", run: () => setModal("group") },
    ...hosts.map((host): PaletteCommand => ({
      id: `host-${host.id}`,
      group: "Saved hosts",
      label: `Connect to ${host.name}`,
      icon: host.protocol === "telnet" ? Cable : Server,
      keywords: `${host.address} ${host.username} ${host.protocol}`,
      hint: host.protocol === "telnet" ? "Telnet" : "SSH",
      run: () => connectToHost(host),
    })),
    { id: "file-new", group: "Files", label: "New text file", icon: FilePlus2, run: openTextEditor },
    { id: "file-open", group: "Files", label: "Open file…", icon: FileCode, run: openWorkspaceFile },
    { id: "file-folder", group: "Files", label: "Open folder…", icon: Folder, run: () => void openFolderDialog() },
    { id: "file-remote", group: "Files", label: "Open remote text file…", icon: Server, run: openRemoteWorkspaceFile },
    { id: "explorer", group: "Files", label: "Show Explorer", icon: Files, hint: "Ctrl+Shift+E", run: showExplorer },
    { id: "split", group: "View", label: "Toggle split pane", icon: Columns2, hint: "Ctrl+\\", run: toggleWorkspaceSplit },
    { id: "home", group: "View", label: "Go to Home", icon: House, run: () => openPage("home") },
    { id: "panel", group: "View", label: sessionPanelVisible ? "Hide side panel" : "Show side panel", icon: PanelLeftClose, run: toggleSessionPanel },
    { id: "appearance", group: "View", label: "Settings: themes, fonts and terminal", icon: Palette, run: openSettings },
    ...NET_TOOLS.map((tool): PaletteCommand => ({ id: `net-${tool.id}`, group: "Network tools", label: tool.label, icon: tool.icon, keywords: tool.short, run: () => openNetworkTool(tool.id) })),
  ];

  const renderPage = (page: PageId): ReactNode => {
    // Main SFTP tab: full local + remote view, independent of any terminal.
    if (page === "sftp") return (
      <SftpPage
        key="sftp-main"
        hosts={hosts}
        request={NO_SFTP_REQUEST}
        onOpenRemoteText={(connection, path) => workspaceRef.current?.openRemoteTextFile(connection, path)}
      />
    );


    if (page === "monitor") {
      return <div className="feature-page"><h1>Monitor</h1><div className="metric-card"><span>Active sessions</span><strong>{hosts.length ? 1 : 0}</strong></div></div>;
    }

    if (page === "find") {
      return <div className="feature-page"><h1>Find</h1><input className="wide-input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search hosts and sessions..." /></div>;
    }

    if (page === "folders") {
      return <div className="feature-page"><h1>Folders</h1><button className="primary" type="button" onClick={() => setModal("group")}>New group</button></div>;
    }

    if (page === "sessions") {
      return <div className="feature-page"><h1>Sessions</h1><button className="primary" type="button" onClick={openLocalTerminal}>New local terminal</button></div>;
    }

    const authLabel = (method: SshAuthMethod) =>
      method === "password" ? "Password" : method === "privateKey" ? "Key file" : "SSH agent / default key";
    const hostRow = (host: Host) => (
      <div
        className="home-host"
        key={host.id}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-iridium-host", host.id);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          event.stopPropagation();
          const hostId = event.dataTransfer.getData("application/x-iridium-host");
          if (hostId) moveHostBefore(hostId, host.id);
        }}
      >
        <span className="home-host-icon">{host.protocol === "telnet" ? <Cable size={16} /> : <HostOsIcon os={host.os} size={18} />}</span>
        <div className="home-host-main">
          <strong>{host.name}</strong>
          <span>{host.username ? `${host.username}@` : ""}{host.address}:{host.port}</span>
        </div>
        <span className="home-host-auth">{host.protocol === "telnet" ? "Telnet" : authLabel(host.authMethod)}</span>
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
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const hostId = event.dataTransfer.getData("application/x-iridium-host");
                    if (hostId) {
                      moveHostToGroup(hostId, group.id);
                      setSelectedGroup(group.id);
                    }
                  }}
                >
                  <span className="group-icon"><Folder size={20} strokeWidth={1.8} /></span>
                  <span><strong>{group.name}</strong><small>{hosts.filter((host) => host.groupId === group.id).length} hosts</small></span>
                </button>
              ))}
            </div>
          </section>

          {selectedGroup && (
            <section className="home-section home-selected-group">
              <div className="home-section-heading">
                <div>
                  <h2>{groups.find((group) => group.id === selectedGroup)?.name ?? "Hosts"}</h2>
                  <p>Hosts in this folder</p>
                </div>
              </div>
              {hosts.filter((host) => host.groupId === selectedGroup).length === 0 ? (
                <div className="home-group-empty">No hosts in this folder. Drag a host here to move it.</div>
              ) : (
                <div
                  className="home-hosts"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    const hostId = event.dataTransfer.getData("application/x-iridium-host");
                    if (hostId) moveHostToGroup(hostId, selectedGroup);
                  }}
                >
                  {hosts.filter((host) => host.groupId === selectedGroup).map(hostRow)}
                </div>
              )}
            </section>
          )}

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
        <button className={activeRail === "home" ? "active" : ""} type="button" title="Home" aria-label="Home" aria-pressed={activeRail === "home"} onClick={() => { setRailPick("home"); openPage("home"); }}><Icon name="home" /></button>
        <button
          className={activeRail === "explorer" ? "active" : ""}
          type="button"
          title="Explorer (Ctrl+Shift+E)"
          aria-label="Open Explorer"
          aria-pressed={activeRail === "explorer"}
          onClick={() => {
            if (sessionPanelVisible && sidePanelMode === "explorer") { setSessionPanelVisible(false); setRailPick("explorer"); }
            else showExplorer();
          }}
        >
          <Files size={17} strokeWidth={1.8} />
        </button>
        <button
          className={activeRail === "network" ? "active" : ""}
          type="button"
          title="Network Tools"
          aria-label="Open Network Tools: port scan, ping, traceroute"
          aria-pressed={activeRail === "network"}
          onClick={() => {
            setRailPick("network");
            if (sessionPanelVisible && sidePanelMode === "network") {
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
        <button className="rail-bottom" type="button" title="Settings" aria-label="Settings" onClick={openSettings}>
          <Icon name="settings" />
        </button>
      </aside>

      {sessionPanelVisible && (
        <>
          <aside
            className={`${sidePanelMode === "sessions" ? "session-panel" : "session-panel tools-panel"}${collapsing ? " collapsing" : ""}`}
            aria-label={sidePanelMode === "explorer" ? "Explorer" : sidePanelMode === "tools" ? "Tools panel" : sidePanelMode === "network" ? "Network Tools panel" : "Session browser"}
          >
            {sidePanelMode === "explorer" ? (
              <FileExplorer
                root={workspaceFolder}
                activePath={activeFilePath}
                onOpenFolder={() => void openFolderDialog()}
                onCloseFolder={() => setFolder(null)}
                onOpenFile={(path) => { workspaceRef.current?.openFilePath(path); }}
                onRenamed={(from, to) => workspaceRef.current?.renamePath(from, to)}
                onDeleted={(path) => workspaceRef.current?.deletePath(path)}
                onNotice={setNotice}
                onClose={() => setSessionPanelVisible(false)}
              />
            ) : sidePanelMode === "network" ? (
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
                        const selected = activeNetTool === item.id;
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
                  <button className="session-new-host" type="button" title="New host" aria-label="New host" onClick={openQuickHost}>
                    <Icon name="add" />
                  </button>
                </div>
                <div className="session-group-tree">
                  {groups.map((group) => {
                    const groupHosts = hosts.filter((host) => host.groupId === group.id && (
                      !search.trim()
                      || `${host.name} ${host.address} ${host.username}`.toLowerCase().includes(search.toLowerCase())
                    ));
                    const expanded = expandedGroups.includes(group.id);
                    return (
                      <div
                        className={`session-group ${selectedGroup === group.id ? "active" : ""}${hostDragTarget?.groupId === group.id ? " drag-target" : ""}`}
                        key={group.id}
                        data-session-group-id={group.id}
                        onDragOver={(event) => {
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "move";
                        }}
                        onDrop={(event) => {
                          event.preventDefault();
                          const hostId = event.dataTransfer.getData("application/x-iridium-host");
                          if (hostId) {
                            moveHostToGroup(hostId, group.id);
                            setSelectedGroup(group.id);
                            setExpandedGroups((current) => current.includes(group.id) ? current : [...current, group.id]);
                          }
                        }}
                      >
                        <button
                          className="session-folder"
                          type="button"
                          onClick={() => {
                            setSelectedGroup(group.id);
                            toggleGroup(group.id);
                            openPage("home");
                          }}
                        >
                          <ChevronDown
                            size={13}
                            className={expanded ? "expanded" : ""}
                          />
                          <Folder size={15} />
                          <strong>{group.name}</strong>
                          <small>{hosts.filter((host) => host.groupId === group.id).length}</small>
                        </button>
                        {expanded && (
                          <div className="session-group-hosts">
                            {groupHosts.map((host) => (
                              <button
                                className={`saved-host${hostDragTarget?.hostId === host.id ? " drag-target" : ""}`}
                                type="button"
                                key={host.id}
                                data-session-host-id={host.id}
                                title={`Connect to ${host.name}`}
                                onPointerDown={(event) => startSessionHostDrag(event, host)}
                                onClick={() => { if (!hostJustDragged.current) connectToHost(host); }}
                              >
                                {host.protocol === "telnet"
                                  ? <Cable size={13} />
                                  : <HostOsIcon os={host.os} size={13} fallback={<SquareTerminal size={13} />} />}
                                <span>{host.name}</span>
                              </button>
                            ))}
                            {groupHosts.length === 0 && <span className="session-group-empty">No matching hosts</span>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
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
            <div className="window-title" data-tauri-drag-region>
              <span className="window-mark" aria-hidden="true"><SquareTerminal size={13} /></span>
              <strong>Iridium</strong>
            </div>
            {["File", "Terminal", "View", "Help"].map((label) => (
              <div className="menu-wrap" key={label}>
                <button type="button" onClick={() => showMenu(label)}>{label}</button>
                {menu === label && (
                  <div className="dropdown" role="menu">
                    {label === "File" && <>
                      {menuItem("New text file", openTextEditor)}
                      {menuItem("Open file…", openWorkspaceFile)}
                      {menuItem("Open folder…", () => void openFolderDialog())}
                      {workspaceFolder && menuItem("Close folder", () => setFolder(null))}
                    </>}
                    {label === "Terminal" && <>
                      {menuItem("New local terminal", openLocalTerminal)}
                      {menuItem("Open terminal in current folder", openTerminalInFolder)}
                      {shells.map((shell) => menuItem(shell.name, () => openShell(shell.path)))}
                      <div className="menu-sep" role="separator" />
                      {menuItem("New host (SSH / Telnet)…", openQuickHost)}
                      {hosts.slice(0, 8).map((host) => menuItem(`Connect to ${host.name}`, () => connectToHost(host)))}
                    </>}
                    {label === "View" && <>
                      {menuItem("Home", () => openPage("home"))}
                      {menuItem("Explorer", showExplorer)}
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
          <div className="window-controls" aria-label="Window controls">
            <button type="button" title="Minimize" aria-label="Minimize" onClick={() => {
              if (!isTauriApp()) return;
              void getCurrentWindow().minimize().catch((reason) => setNotice(`Could not minimize: ${String(reason)}`));
            }}><Minus size={14} /></button>
            <button type="button" title="Maximize" aria-label="Maximize" onClick={() => {
              if (!isTauriApp()) return;
              void getCurrentWindow().toggleMaximize().catch((reason) => setNotice(`Could not resize window: ${String(reason)}`));
            }}><Maximize2 size={13} /></button>
            <button className="window-close" type="button" title="Close" aria-label="Close" onClick={() => {
              if (!isTauriApp()) return;
              void getCurrentWindow().close().catch((reason) => setNotice(`Could not close window: ${String(reason)}`));
            }}><X size={14} /></button>
          </div>
        </nav>

        <div className="workspace-tabbed-root">
          <WorkspaceView
            ref={workspaceRef}
            appearance={appearance}
            hosts={hosts.map((host): WorkspaceHost => ({
              id: host.id,
              name: host.name,
              address: host.address,
              username: host.username,
              port: host.port,
              protocol: host.protocol,
              authMethod: host.authMethod,
              privateKeyPath: host.privateKeyPath,
            }))}
            visible
            onSplitChange={setWorkspaceSplit}
            onAddHost={openQuickHost}
            onActivate={noop}
            onHostConnected={detectHostOs}
            onActiveNetToolChange={setActiveNetTool}
            onActivePageChange={setActivePage}
            renderPage={renderPage}
            workspaceFolder={workspaceFolder}
            onRevealInExplorer={showExplorer}
            onNotice={setNotice}
            onActiveFileChange={setActiveFilePath}
          />
        </div>
      </section>

      {dropActive && (
        <div className="drop-overlay" aria-hidden="true">
          <div><Folder size={28} /><strong>Drop a folder or file to open it</strong></div>
        </div>
      )}

      {modal === "host" && (
        <HostDialog
          groups={groups}
          defaultGroup={selectedGroup}
          initialTarget={quickTarget}
          onCancel={() => setModal(null)}
          onSubmit={saveHost}
        />
      )}
      {modal === "group" && (
        <Modal title="New group" onClose={() => setModal(null)}>
          <form className="form-grid" onSubmit={addGroup}>
            <label>Name<input name="name" placeholder="My Servers" required /></label>
            <div className="modal-actions"><button type="button" onClick={() => setModal(null)}>Cancel</button><button className="primary" type="submit">Create</button></div>
          </form>
        </Modal>
      )}
      {modal === "palette" && <CommandPalette commands={paletteCommands} onClose={() => setModal(null)} />}
      {modal === "multiexec" && (
        <MultiExec
          terminals={multiTerminals}
          onSend={(ids, text) => workspaceRef.current?.sendToTerminals(ids, text) ?? Promise.resolve(0)}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "settings" && (
        <Modal title="Settings" className="appearance-modal" onClose={() => setModal(null)}>
          <div className="settings-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={settingsTab === "appearance"} className={settingsTab === "appearance" ? "active" : ""} onClick={() => setSettingsTab("appearance")}>Appearance</button>
            <button type="button" role="tab" aria-selected={settingsTab === "terminal"} className={settingsTab === "terminal" ? "active" : ""} onClick={() => setSettingsTab("terminal")}>Terminal</button>
            <button type="button" role="tab" aria-selected={settingsTab === "copyright"} className={settingsTab === "copyright" ? "active" : ""} onClick={() => setSettingsTab("copyright")}>Copyright</button>
          </div>
          {settingsTab === "copyright" ? (
            <div className="appearance-content copyright-content">
              <section className="copyright-profile-card">
                <div className="copyright-profile-top">
                  <div className="copyright-avatar" aria-hidden="true">SR</div>
                  <div className="copyright-profile-copy">
                    <span className="copyright-eyebrow">APPLICATION AUTHOR</span>
                    <h3>Sakib_H. Readoy</h3>
                    <p>Jr. DevOps Engineer · Shomvob Technologies Ltd</p>
                  </div>
                </div>
                <div className="copyright-links">
                  <button type="button" onClick={() => openExternalLink("https://www.linkedin.com/in/readoy-cse")}>
                    <span className="copyright-link-icon"><ExternalLink size={16} /></span>
                    <span><small>LinkedIn</small><strong>readoy-cse</strong></span>
                  </button>
                  <button type="button" onClick={() => openExternalLink("https://github.com/readoy-cse")}>
                    <span className="copyright-link-icon"><GitBranch size={16} /></span>
                    <span><small>GitHub</small><strong>readoy-cse</strong></span>
                  </button>
                  <button type="button" onClick={() => openExternalLink("https://readoy.bro.bo")}>
                    <span className="copyright-link-icon"><Globe size={16} /></span>
                    <span><small>Portfolio</small><strong>readoy.bro.bo</strong></span>
                  </button>
                </div>
              </section>
              <section className="copyright-details">
                <span className="copyright-app-icon"><SquareTerminal size={20} /></span>
                <div>
                  <h4>Iridium <span>v0.1.0</span></h4>
                  <p>Local-first terminal, SSH, SFTP, text editor, and network tools.</p>
                </div>
              </section>
              <footer className="copyright-footer">
                <p className="copyright-notice">Copyright © 2026 Sakib_H. Readoy. All rights reserved.</p>
                <div className="copyright-third-party">
                  <span>Built with</span>
                <div className="copyright-list">
                  <span>Tauri</span>
                  <span>React</span>
                  <span>TypeScript</span>
                  <span>Vite</span>
                  <span>xterm.js</span>
                  <span>Monaco Editor</span>
                  <span>Rust and portable-pty</span>
                </div>
                </div>
              </footer>
            </div>
          ) : settingsTab === "terminal" ? (
            <TerminalSettings appearance={appearance} shells={shells} onChange={updateAppearance} />
          ) : (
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
          )}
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
