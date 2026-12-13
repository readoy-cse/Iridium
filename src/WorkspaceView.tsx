import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  FileCode,
  House,
  Pin,
  Plus,
  SquareTerminal,
  X,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { open as chooseOpen } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import NetworkTools from "./NetworkTools";
import NetworkExtras from "./NetworkExtras";
import { isExtraTool, NET_TOOLS, type NetTool } from "./netShared";
import { FileEditor } from "./FileEditor";
import { SftpPage } from "./SftpPage";
import { TerminalView, type LocalShell, type TerminalConnection } from "./TerminalView";
import type { AppearanceSettings } from "./appearance";
import type {
  EditorTab,
  PageId,
  PaneId,
  WorkspaceHost,
  WorkspaceTab,
} from "./workspaceTypes";

const TEXT_FILE_EXTENSIONS = [
  "txt", "md", "json", "yaml", "yml", "toml", "conf", "cfg", "ini", "log",
  "sh", "ps1", "py", "js", "jsx", "ts", "tsx", "rs", "html", "css", "xml",
  "sql", "env",
];

type PaneState = {
  tabs: WorkspaceTab[];
  activeTabId: string | null;
};

export interface OpenTerminalInfo {
  tabId: string;
  title: string;
  kind: "local" | "ssh" | "telnet";
}

export interface WorkspaceViewHandle {
  openTerminal: (connection?: TerminalConnection, shell?: LocalShell, cwd?: string) => void;
  openNetworkTool: (tool: NetTool) => void;
  openPage: (page: PageId, paneId?: PaneId) => void;
  listTerminals: () => OpenTerminalInfo[];
  sendToTerminals: (tabIds: string[], text: string) => Promise<number>;
  openLocalFile: () => void;
  openRemoteFile: () => void;
  openRemoteTextFile: (connection: TerminalConnection, path: string) => void;
  newTextFile: () => void;
  toggleSplit: () => void;
  openFilePath: (path: string) => void;
  renamePath: (from: string, to: string) => void;
  deletePath: (path: string) => void;
}

function normalisePath(path: string) {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function isTauriApp() {
  return "__TAURI_INTERNALS__" in window;
}

function fileName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function NetworkTabIcon({ tool }: { tool: NetTool }) {
  const Glyph = (NET_TOOLS.find((item) => item.id === tool) ?? NET_TOOLS[0]).icon;
  return <Glyph />;
}

function initialPanes(): Record<PaneId, PaneState> {
  return {
    left: { tabs: [], activeTabId: null },
    right: { tabs: [], activeTabId: null },
  };
}

export const WorkspaceView = forwardRef<
  WorkspaceViewHandle,
  {
    appearance: AppearanceSettings;
    hosts: WorkspaceHost[];
    visible: boolean;
    onSplitChange: (split: boolean) => void;
    onAddHost: () => void;
    onActivate: () => void;
    onHostConnected?: (hostId: string) => void;
    onNotice: (message: string) => void;
    onActiveFileChange?: (path: string | null) => void;
    onActiveNetToolChange?: (tool: NetTool | null) => void;
    onActivePageChange?: (page: PageId | null) => void;
    renderPage: (page: PageId, compact?: boolean) => ReactNode;
    workspaceFolder?: string | null;
    onRevealInExplorer?: (path: string) => void;
  }
>(function WorkspaceView({ appearance, hosts, visible, onSplitChange, onAddHost, onActivate, onHostConnected, onNotice, onActiveFileChange, onActiveNetToolChange, onActivePageChange, renderPage, workspaceFolder, onRevealInExplorer }, ref) {
  const [panes, setPanes] = useState<Record<PaneId, PaneState>>(initialPanes);
  const [activePaneId, setActivePaneId] = useState<PaneId>("left");
  const [split, setSplit] = useState(false);
  const [splitRatio, setSplitRatio] = useState(52);
  const splitDrag = useRef<number | null>(null);
  const [remoteFileOpen, setRemoteFileOpen] = useState(false);
  const [remoteHostId, setRemoteHostId] = useState("");
  const [remotePath, setRemotePath] = useState("");
  const [remotePaneId, setRemotePaneId] = useState<PaneId>("left");
  const [remoteError, setRemoteError] = useState("");
  const browserFileRef = useRef<HTMLInputElement>(null);
  const browserOpenPaneRef = useRef<PaneId>("left");
  const [sftpWidth, setSftpWidth] = useState(() => Number(localStorage.getItem("iridium.sftpPanelWidth")) || 480);
  const sftpDrag = useRef<{ right: number; width: number } | null>(null);
  useEffect(() => { localStorage.setItem("iridium.sftpPanelWidth", String(sftpWidth)); }, [sftpWidth]);
  const toggleSplit = useCallback(() => setSplit((current) => !current), []);
  const sessionIds = useRef(new Map<string, string>());
  const panesRef = useRef(panes);
  panesRef.current = panes;

  const addTab = useCallback((tab: WorkspaceTab, paneId: PaneId = activePaneId) => {
    setPanes((current) => ({
      ...current,
      [paneId]: {
        tabs: [...current[paneId].tabs, tab],
        activeTabId: tab.id,
      },
    }));
    setActivePaneId(paneId);
    onActivate();
  }, [activePaneId, onActivate]);

  const activeVisiblePane: PaneId = split ? activePaneId : "left";
  const openTerminal = useCallback((connection?: TerminalConnection, paneId = activeVisiblePane, shell?: LocalShell, cwd?: string) => {
    const chosen = shell ?? (appearance.defaultShell.trim() || undefined);
    const shellTitle = chosen === "pwsh" ? "PowerShell" : chosen === "cmd" ? "Command Prompt" : chosen === "wsl" ? "WSL"
      : chosen ? (chosen.split(/[\\/]/).pop() ?? chosen).replace(/\.exe$/i, "") : "Local Terminal";
    addTab({
      id: crypto.randomUUID(),
      kind: "terminal",
      title: connection?.label ?? shellTitle,
      connection,
      shell,
      cwd,
    }, paneId);
  }, [activeVisiblePane, addTab, appearance.defaultShell]);

  const openNetworkTool = useCallback((tool: NetTool) => {
    for (const paneId of ["left", "right"] as const) {
      const existing = panesRef.current[paneId].tabs.find((tab) => tab.kind === "network" && tab.tool === tool);
      if (existing) {
        setPanes((current) => ({ ...current, [paneId]: { ...current[paneId], activeTabId: existing.id } }));
        setActivePaneId(paneId);
        onActivate();
        return;
      }
    }
    const info = NET_TOOLS.find((item) => item.id === tool);
    addTab({ id: crypto.randomUUID(), kind: "network", title: info?.label ?? "Network tool", tool }, activeVisiblePane);
  }, [activeVisiblePane, addTab, onActivate]);

  const openPage = useCallback((page: PageId, paneId: PaneId = "left") => {
    for (const existingPaneId of ["left", "right"] as const) {
      const existing = panesRef.current[existingPaneId].tabs.find((tab) => tab.kind === "page" && tab.page === page);
      if (existing) {
        setPanes((current) => {
          if (existingPaneId === paneId) {
            return { ...current, [paneId]: { ...current[paneId], activeTabId: existing.id } };
          }
          const sourceTabs = current[existingPaneId].tabs.filter((tab) => tab.id !== existing.id);
          const sourceActive = sourceTabs.some((tab) => tab.id === current[existingPaneId].activeTabId)
            ? current[existingPaneId].activeTabId
            : sourceTabs[sourceTabs.length - 1]?.id ?? null;
          return {
            ...current,
            [existingPaneId]: { tabs: sourceTabs, activeTabId: sourceActive },
            [paneId]: { tabs: [...current[paneId].tabs, existing], activeTabId: existing.id },
          };
        });
        setActivePaneId(paneId);
        onActivate();
        return;
      }
    }
    const title = page === "home" ? "Home" : page === "sftp" ? "SFTP" : page === "monitor" ? "Monitor" : page === "find" ? "Find" : page === "folders" ? "Folders" : "Sessions";
    addTab({ id: crypto.randomUUID(), kind: "page", title, page }, paneId);
  }, [addTab, onActivate]);

  // Terminal "SFTP" button: dock/undock a remote-only SFTP panel inside THAT terminal tab.
  // It lives and dies with the tab, so several terminals can each have their own SFTP connection.
  const toggleTerminalSftp = useCallback((terminalTabId: string) => {
    setPanes((current) => {
      const mapTabs = (tabs: WorkspaceTab[]) => tabs.map((tab) => (tab.id === terminalTabId && tab.kind === "terminal" ? { ...tab, sftpOpen: !tab.sftpOpen } : tab));
      return {
        left: { ...current.left, tabs: mapTabs(current.left.tabs) },
        right: { ...current.right, tabs: mapTabs(current.right.tabs) },
      };
    });
  }, []);

  const listTerminals = useCallback((): OpenTerminalInfo[] => {
    const list: OpenTerminalInfo[] = [];
    for (const paneId of ["left", "right"] as const) {
      for (const tab of panesRef.current[paneId].tabs) {
        if (tab.kind === "terminal" && sessionIds.current.has(tab.id)) {
          list.push({ tabId: tab.id, title: tab.title, kind: tab.connection ? (tab.connection.protocol === "telnet" ? "telnet" : "ssh") : "local" });
        }
      }
    }
    return list;
  }, []);

  const sendToTerminals = useCallback(async (tabIds: string[], text: string) => {
    let sent = 0;
    for (const tabId of tabIds) {
      const sessionId = sessionIds.current.get(tabId);
      if (!sessionId) continue;
      try {
        await invoke("write_terminal", { sessionId, data: text });
        sent += 1;
      } catch {
        /* the session ended; skip it */
      }
    }
    return sent;
  }, []);

  const newTextFile = useCallback((paneId = activeVisiblePane) => {
    addTab({
      id: crypto.randomUUID(),
      kind: "editor",
      title: "Untitled",
      origin: "local",
      dirty: false,
    }, paneId);
  }, [activeVisiblePane, addTab]);

  const openLocalFile = useCallback(async (paneId = activeVisiblePane) => {
    onActivate();
    if (!isTauriApp()) {
      browserOpenPaneRef.current = paneId;
      browserFileRef.current?.click();
      return;
    }

    try {
      const selectedPath = await chooseOpen({
        multiple: false,
        title: "Open text file",
        filters: [{ name: "Text files", extensions: TEXT_FILE_EXTENSIONS }],
      });
      if (typeof selectedPath !== "string") return;
      addTab({
        id: crypto.randomUUID(),
        kind: "editor",
        title: fileName(selectedPath),
        origin: "local",
        path: selectedPath,
        dirty: false,
      }, paneId);
    } catch (reason) {
      onNotice(`Could not open file: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }, [activeVisiblePane, addTab, onActivate, onNotice]);

  const openRemoteFile = useCallback((paneId = activeVisiblePane) => {
    if (!isTauriApp()) {
      onNotice("Remote text editing is available in the desktop app.");
      return;
    }
    setRemotePaneId(paneId);
    setRemoteHostId(hosts.find((host) => host.protocol === "ssh")?.id ?? "");
    setRemotePath("");
    setRemoteError("");
    setRemoteFileOpen(true);
  }, [activeVisiblePane, hosts, onNotice]);

  const openRemoteTextFile = useCallback((connection: TerminalConnection, path: string, paneId = activeVisiblePane) => {
    addTab({
      id: crypto.randomUUID(),
      kind: "editor",
      title: fileName(path),
      origin: "remote",
      path,
      connection,
      dirty: false,
    }, paneId);
  }, [activeVisiblePane, addTab]);

  const openFilePath = useCallback((path: string) => {
    const wanted = normalisePath(path);
    for (const paneId of ["left", "right"] as const) {
      const existing = panes[paneId].tabs.find((tab) => tab.kind === "editor" && tab.origin === "local" && tab.path && normalisePath(tab.path) === wanted);
      if (existing) {
        setPanes((current) => ({ ...current, [paneId]: { ...current[paneId], activeTabId: existing.id } }));
        setActivePaneId(paneId);
        onActivate();
        return;
      }
    }
    addTab({ id: crypto.randomUUID(), kind: "editor", title: fileName(path), origin: "local", path, dirty: false }, activeVisiblePane);
  }, [panes, addTab, activeVisiblePane, onActivate]);

  const renamePath = useCallback((from: string, to: string) => {
    const source = normalisePath(from);
    setPanes((current) => {
      const remap = (pane: PaneState): PaneState => ({
        ...pane,
        tabs: pane.tabs.map((tab) => {
          if (tab.kind !== "editor" || tab.origin !== "local" || !tab.path) return tab;
          const normal = normalisePath(tab.path);
          if (normal !== source && !normal.startsWith(source + "/")) return tab;
          const path = to + tab.path.slice(from.length);
          return { ...tab, path, title: fileName(path) };
        }),
      });
      return { left: remap(current.left), right: remap(current.right) };
    });
  }, []);

  const deletePath = useCallback((path: string) => {
    const target = normalisePath(path);
    setPanes((current) => {
      const prune = (pane: PaneState): PaneState => {
        const tabs = pane.tabs.filter((tab) => {
          if (tab.kind !== "editor" || tab.origin !== "local" || !tab.path || tab.dirty) return true;
          const normal = normalisePath(tab.path);
          return normal !== target && !normal.startsWith(target + "/");
        });
        const activeTabId = tabs.some((tab) => tab.id === pane.activeTabId) ? pane.activeTabId : tabs[tabs.length - 1]?.id ?? null;
        return { tabs, activeTabId };
      };
      return { left: prune(current.left), right: prune(current.right) };
    });
  }, []);

  useEffect(() => {
    const pane = panes[split ? activePaneId : "left"];
    const tab = pane.tabs.find((item) => item.id === pane.activeTabId);
    onActiveFileChange?.(tab?.kind === "editor" && tab.origin === "local" && tab.path ? tab.path : null);
    onActiveNetToolChange?.(tab?.kind === "network" ? tab.tool : null);
    onActivePageChange?.(tab?.kind === "page" ? tab.page : null);
  }, [panes, split, activePaneId, onActiveFileChange, onActiveNetToolChange, onActivePageChange]);

  useImperativeHandle(ref, () => ({
    openFilePath,
    renamePath,
    deletePath,
    openTerminal: (connection, shell, cwd) => openTerminal(connection, undefined, shell, cwd),
    openNetworkTool,
    openPage,
    listTerminals,
    sendToTerminals,
    openLocalFile: () => void openLocalFile(),
    openRemoteFile: () => openRemoteFile(),
    openRemoteTextFile,
    newTextFile: () => newTextFile(),
    toggleSplit,
  }), [newTextFile, openLocalFile, openRemoteFile, openRemoteTextFile, openTerminal, openNetworkTool, openPage, listTerminals, sendToTerminals, toggleSplit, openFilePath, renamePath, deletePath]);

  useEffect(() => onSplitChange(split), [onSplitChange, split]);

  // Closing the last tab of a split pane collapses the split instead of showing a Home page there.
  const previousCounts = useRef({ left: 0, right: 0 });
  useEffect(() => {
    const previous = previousCounts.current;
    const left = panes.left.tabs.length;
    const right = panes.right.tabs.length;
    previousCounts.current = { left, right };
    if (!split) return;
    if (previous.right > 0 && right === 0) {
      setSplit(false);
      setActivePaneId("left");
    } else if (previous.left > 0 && left === 0 && right > 0) {
      setPanes((current) => ({ left: current.right, right: { tabs: [], activeTabId: null } }));
      setSplit(false);
      setActivePaneId("left");
    }
  }, [panes, split]);

  const openBrowserFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      onNotice("Text files must be 4 MB or smaller.");
      return;
    }
    try {
      const content = await file.text();
      if (content.includes("\0")) {
        onNotice("This file looks like binary data, not a text file.");
        return;
      }
      addTab({
        id: crypto.randomUUID(),
        kind: "editor",
        title: file.name,
        origin: "browser",
        initialContent: content,
        dirty: false,
      }, browserOpenPaneRef.current);
    } catch (reason) {
      onNotice(`Could not read file: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  };

  const createRemoteFileTab = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const host = hosts.find((item) => item.id === remoteHostId);
    const path = remotePath.trim();
    if (!host) {
      setRemoteError("Choose a saved host first.");
      return;
    }
    if (host.authMethod === "password") {
      setRemoteError("Remote text editing requires SSH-agent or private-key authentication; saved passwords are not supported by SFTP.");
      return;
    }
    if (!path) {
      setRemoteError("Enter a remote file path.");
      return;
    }

    addTab({
      id: crypto.randomUUID(),
      kind: "editor",
      title: fileName(path),
      origin: "remote",
      path,
      connection: {
        hostId: host.id,
        host: host.address,
        username: host.username,
        port: host.port,
        label: host.name,
        protocol: "ssh",
        authMethod: host.authMethod,
        privateKeyPath: host.privateKeyPath,
      },
      dirty: false,
    }, remotePaneId);
    setRemoteFileOpen(false);
  };

  const selectTab = (paneId: PaneId, tabId: string) => {
    setPanes((current) => ({
      ...current,
      [paneId]: { ...current[paneId], activeTabId: tabId },
    }));
    setActivePaneId(paneId);
  };

  const closeTab = (paneId: PaneId, tabId: string) => {
    const pane = panes[paneId];
    const tab = pane.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    if (tab.kind === "editor" && tab.dirty && !window.confirm(`Discard unsaved changes in "${tab.title}"?`)) {
      return;
    }

    setPanes((current) => {
      const tabs = current[paneId].tabs.filter((item) => item.id !== tabId);
      const activeTabId = current[paneId].activeTabId === tabId
        ? tabs[tabs.length - 1]?.id ?? null
        : current[paneId].activeTabId;
      return {
        ...current,
        [paneId]: { tabs, activeTabId },
      };
    });
  };

  const updateEditorTab = (
    paneId: PaneId,
    tabId: string,
    update: (tab: EditorTab) => EditorTab,
  ) => {
    setPanes((current) => ({
      ...current,
      [paneId]: {
        ...current[paneId],
        tabs: current[paneId].tabs.map((tab) =>
          tab.id === tabId && tab.kind === "editor" ? update(tab) : tab,
        ),
      },
    }));
  };

  /** Moves a tab to another position or pane. Components stay mounted, so terminals keep running. */
  const moveTab = (fromPane: PaneId, tabId: string, toPane: PaneId, beforeId?: string) => {
    if (beforeId === tabId) return;
    setPanes((current) => {
      const tab = current[fromPane].tabs.find((item) => item.id === tabId);
      if (!tab) return current;
      const sourceTabs = current[fromPane].tabs.filter((item) => item.id !== tabId);
      const base = fromPane === toPane ? sourceTabs : [...current[toPane].tabs];
      const index = beforeId ? base.findIndex((item) => item.id === beforeId) : -1;
      const destTabs = [...base];
      destTabs.splice(index < 0 ? destTabs.length : index, 0, tab);
      if (fromPane === toPane) return { ...current, [toPane]: { ...current[toPane], tabs: destTabs } };
      const sourceActive = current[fromPane].activeTabId === tabId ? sourceTabs[sourceTabs.length - 1]?.id ?? null : current[fromPane].activeTabId;
      return {
        ...current,
        [fromPane]: { tabs: sourceTabs, activeTabId: sourceActive },
        [toPane]: { tabs: destTabs, activeTabId: tabId },
      };
    });
    if (toPane === "right") setSplit(true);
    setActivePaneId(toPane);
  };

  const closeMany = (paneId: PaneId, ids: string[]) => {
    const tabs = panes[paneId].tabs.filter((tab) => ids.includes(tab.id));
    if (tabs.length === 0) return;
    const dirty = tabs.filter((tab) => tab.kind === "editor" && tab.dirty);
    if (dirty.length > 0 && !window.confirm(`Discard unsaved changes in ${dirty.length === 1 ? `"${dirty[0].title}"` : `${dirty.length} files`}?`)) return;
    setPanes((current) => {
      const remaining = current[paneId].tabs.filter((tab) => !ids.includes(tab.id));
      const activeTabId = remaining.some((tab) => tab.id === current[paneId].activeTabId)
        ? current[paneId].activeTabId
        : remaining[remaining.length - 1]?.id ?? null;
      return { ...current, [paneId]: { tabs: remaining, activeTabId } };
    });
  };

  const togglePin = (paneId: PaneId, tabId: string) => {
    setPanes((current) => {
      const tabs = current[paneId].tabs.map((tab) => (tab.id === tabId ? { ...tab, pinned: !tab.pinned } : tab));
      const target = tabs.find((tab) => tab.id === tabId);
      const rest = tabs.filter((tab) => tab.id !== tabId);
      const pinned = rest.filter((tab) => tab.pinned);
      const loose = rest.filter((tab) => !tab.pinned);
      const ordered = target?.pinned ? [...pinned, target, ...loose] : [...pinned, target!, ...loose];
      return { ...current, [paneId]: { ...current[paneId], tabs: ordered } };
    });
  };

  const tabFilePath = (tab: WorkspaceTab): string | null => (tab.kind === "editor" && tab.path ? tab.path : null);

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotice("Copied to clipboard");
    } catch {
      onNotice("Could not copy to the clipboard.");
    }
  };

  const relativePath = (tab: WorkspaceTab): string | null => {
    const path = tabFilePath(tab);
    if (!path) return null;
    if (tab.kind === "editor" && tab.origin === "local" && workspaceFolder) {
      const root = normalisePath(workspaceFolder);
      if (normalisePath(path).startsWith(root + "/")) return path.slice(workspaceFolder.replace(/[\\/]+$/, "").length + 1);
    }
    return path;
  };

  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; paneId: PaneId; tabId: string } | null>(null);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    document.querySelectorAll(".workspace-tab.active").forEach((element) => element.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }, [panes]);

  // Pointer-based tab dragging: HTML5 drag and drop does not work in the Tauri window on Windows
  // because the native file-drop handler is enabled.
  type DropTarget = { paneId: PaneId; beforeId?: string };
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [dragGhost, setDragGhost] = useState<{ x: number; y: number; title: string } | null>(null);
  const justDragged = useRef(false);

  const resolveDropTarget = (x: number, y: number): DropTarget | null => {
    const element = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!element) return null;
    if (element.closest(".split-drop-zone")) return { paneId: "right" };
    const tabElement = element.closest<HTMLElement>(".workspace-tab[data-tab-id]");
    if (tabElement) {
      const paneId = tabElement.dataset.pane as PaneId;
      const rect = tabElement.getBoundingClientRect();
      if (x < rect.left + rect.width / 2) return { paneId, beforeId: tabElement.dataset.tabId };
      const next = tabElement.nextElementSibling as HTMLElement | null;
      return { paneId, beforeId: next?.dataset.tabId };
    }
    const owner = element.closest<HTMLElement>("[data-pane]");
    return owner ? { paneId: owner.dataset.pane as PaneId } : null;
  };

  const startTabDrag = (event: React.PointerEvent, paneId: PaneId, tab: WorkspaceTab) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest(".workspace-tab-close")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let target: DropTarget | null = null;
    const onMove = (move: PointerEvent) => {
      if (!active) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < 6) return;
        active = true;
        setDragging(true);
      }
      target = resolveDropTarget(move.clientX, move.clientY);
      setDropTarget(target);
      setDragGhost({ x: move.clientX, y: move.clientY, title: tab.title });
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      if (!active) return;
      setDragging(false);
      setDropTarget(null);
      setDragGhost(null);
      justDragged.current = true;
      window.setTimeout(() => { justDragged.current = false; }, 0);
      if (target) moveTab(paneId, tab.id, target.paneId, target.beforeId);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const startSplitResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    splitDrag.current = event.clientX;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveSplitResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (splitDrag.current === null) return;
    const paneElement = event.currentTarget.parentElement;
    if (!paneElement) return;
    const rect = paneElement.getBoundingClientRect();
    const ratio = ((event.clientX - rect.left) / rect.width) * 100;
    setSplitRatio(Math.max(25, Math.min(75, ratio)));
  };

  const stopSplitResize = (event: React.PointerEvent<HTMLDivElement>) => {
    splitDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const closeActiveTab = () => {
    const activeTabId = panes[activePaneId].activeTabId;
    if (activeTabId) closeTab(activePaneId, activeTabId);
  };

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (remoteFileOpen) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest(".xterm") && !["tab", "1", "2"].includes(key)) return;
      if ((key === "o" || key === "p") && !event.shiftKey) {
        event.preventDefault();
        void openLocalFile();
      } else if (key === "n" && !event.shiftKey) {
        event.preventDefault();
        newTextFile();
      } else if (key === "w" && panes[activePaneId].activeTabId) {
        event.preventDefault();
        closeActiveTab();
      } else if (event.key === "Tab") {
        const tabs = panes[activePaneId].tabs;
        if (tabs.length < 2) return;
        event.preventDefault();
        const index = tabs.findIndex((tab) => tab.id === panes[activePaneId].activeTabId);
        const step = event.shiftKey ? -1 : 1;
        selectTab(activePaneId, tabs[(index + step + tabs.length) % tabs.length].id);
      } else if (key === "\\") {
        event.preventDefault();
        toggleSplit();
      } else if (key === "1") {
        event.preventDefault();
        setActivePaneId("left");
      } else if (key === "2") {
        event.preventDefault();
        setSplit(true);
        setActivePaneId("right");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, remoteFileOpen, panes, activePaneId, openLocalFile, newTextFile, toggleSplit]);

  const sshHosts = hosts.filter((host) => host.protocol === "ssh");
  const selectedHostExists = sshHosts.some((host) => host.id === remoteHostId);

  return (
    <div className="workspace-tabs">
      <div
        className={split ? "workspace-panes is-split" : "workspace-panes"}
        style={split ? {
          gridTemplateColumns: `minmax(220px, ${splitRatio}fr) 5px minmax(220px, ${100 - splitRatio}fr)`,
        } : undefined}
      >
        {(["left", "right"] as const).map((paneId) => {
          const pane = panes[paneId];
          if (paneId === "right" && !split) return null;
          const column = paneId === "right" && split ? 3 : 1;
          return (
            <div
              className={`workspace-tab-strip ${paneId === "right" ? "right-pane" : ""} ${dropTarget?.paneId === paneId && !dropTarget.beforeId ? "drop-end" : ""}`}
              data-pane={paneId}
              key={`strip-${paneId}`}
              style={{ gridColumn: column, gridRow: 1 }}
              role="tablist"
              aria-label={`${paneId} workspace tabs`}
              onMouseDown={() => setActivePaneId(paneId)}
              onWheel={(event) => { if (event.deltaY && !event.shiftKey) event.currentTarget.scrollLeft += event.deltaY; }}
              onDoubleClick={(event) => { if (event.target === event.currentTarget) openTerminal(undefined, paneId); }}
            >
              {pane.tabs.map((tab) => (
                <div
                  className={`workspace-tab ${pane.activeTabId === tab.id ? "active" : ""} ${tab.pinned ? "pinned" : ""} ${dropTarget?.beforeId === tab.id ? "drop-before" : ""}`}
                  key={tab.id}
                  data-tab-id={tab.id}
                  data-pane={paneId}
                  onPointerDown={(event) => startTabDrag(event, paneId, tab)}
                  onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); closeMany(paneId, [tab.id]); } }}
                  onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    selectTab(paneId, tab.id);
                    setSubmenuOpen(false);
                    setTabMenu({ x: Math.min(event.clientX, window.innerWidth - 250), y: Math.min(event.clientY, window.innerHeight - 380), paneId, tabId: tab.id });
                  }}
                >
                  <button
                    className="workspace-tab-select"
                    type="button"
                    role="tab"
                    aria-selected={pane.activeTabId === tab.id}
                    title={tab.title}
                    onClick={() => { if (!justDragged.current) selectTab(paneId, tab.id); }}
                  >
                    {tab.kind === "editor" ? <FileCode /> : tab.kind === "network" ? <NetworkTabIcon tool={tab.tool} /> : tab.kind === "page" ? <House /> : <SquareTerminal />}
                    <span>{tab.title}</span>
                    {tab.kind === "editor" && tab.dirty && <i aria-label="Unsaved changes" />}
                  </button>
                  {tab.pinned ? (
                    <button className="workspace-tab-close pinned-icon" type="button" title="Unpin" aria-label={`Unpin ${tab.title}`} onClick={() => togglePin(paneId, tab.id)}><Pin /></button>
                  ) : (
                    <button className="workspace-tab-close" type="button" title={`Close ${tab.title}`} aria-label={`Close ${tab.title}`} onClick={() => closeMany(paneId, [tab.id])}><X /></button>
                  )}
                </div>
              ))}
              <button
                className="workspace-tab-add"
                type="button"
                title="New local terminal in this pane"
                aria-label={`New tab in ${paneId} pane`}
                onClick={() => openTerminal(undefined, paneId)}
              >
                <Plus />
              </button>
            </div>
          );
        })}

        {split && (
          <div
            className="workspace-pane-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize workspace panes"
            style={{ gridColumn: 2, gridRow: "1 / 3" }}
            onPointerDown={startSplitResize}
            onPointerMove={moveSplitResize}
            onPointerUp={stopSplitResize}
          />
        )}

        {(["left", "right"] as const).flatMap((paneId) => {
          const pane = panes[paneId];
          const paneVisible = paneId === "left" || split;
          const column = paneId === "right" && split ? 3 : 1;
          const surfaceProps = (tabActive: boolean) => ({
            className: `workspace-tab-surface ${tabActive && paneVisible ? "active" : ""} ${paneId === "right" && split ? "right-pane" : ""} ${activePaneId === paneId ? "focused" : ""}`,
            style: { gridColumn: column, gridRow: 2 },
            onMouseDown: () => setActivePaneId(paneId),
            "data-pane": paneId,
          });
          const surfaces = pane.tabs.map((tab) => {
            const tabActive = pane.activeTabId === tab.id;
            return (
              <div {...surfaceProps(tabActive)} aria-hidden={!tabActive || !paneVisible} key={tab.id}>
                {tab.kind === "terminal" ? (
                  <div className="terminal-with-sftp">
                  <TerminalView
                    connection={tab.connection}
                    shell={tab.shell}
                    cwd={tab.cwd}
                    appearance={appearance}
                    onOpenSftp={() => toggleTerminalSftp(tab.id)}
                    onSession={(sessionId) => {
                      if (sessionId) {
                        sessionIds.current.set(tab.id, sessionId);
                        if (tab.connection) onHostConnected?.(tab.connection.hostId);
                      }
                      else sessionIds.current.delete(tab.id);
                    }}
                  />
                  {tab.sftpOpen && tab.connection && (
                    <>
                    <div
                      className="terminal-sftp-divider"
                      role="separator"
                      aria-orientation="vertical"
                      onPointerDown={(event) => {
                        const box = event.currentTarget.parentElement!.getBoundingClientRect();
                        sftpDrag.current = { right: box.right, width: box.width };
                        event.currentTarget.setPointerCapture(event.pointerId);
                      }}
                      onPointerMove={(event) => {
                        const drag = sftpDrag.current;
                        if (!drag) return;
                        setSftpWidth(Math.round(Math.min(drag.width - 240, Math.max(280, drag.right - event.clientX))));
                      }}
                      onPointerUp={() => { sftpDrag.current = null; }}
                    />
                    <div className="terminal-sftp-side" style={{ flexBasis: sftpWidth }}>
                      <SftpPage
                        hosts={hosts}
                        request={{ hostId: tab.connection.hostId, nonce: 1 }}
                        onOpenRemoteText={(connection, path) => openRemoteTextFile(connection, path)}
                        onOpenFullSftp={() => openPage("sftp")}
                        onClose={() => toggleTerminalSftp(tab.id)}
                        compact
                      />
                    </div>
                    </>
                  )}
                  </div>
                ) : tab.kind === "page" ? (
                  <div className="network-tab">{renderPage(tab.page)}</div>
                ) : tab.kind === "network" ? (
                  <div className="network-tab">
                    {isExtraTool(tab.tool)
                      ? <NetworkExtras tool={tab.tool} />
                      : <NetworkTools tool={tab.tool} hosts={hosts.map((host) => ({ name: host.name, address: host.address }))} />}
                  </div>
                ) : (
                  <FileEditor
                    tab={tab}
                    appearance={appearance}
                    onDirtyChange={(dirty) => updateEditorTab(paneId, tab.id, (current) => current.dirty === dirty ? current : { ...current, dirty })}
                    onSaved={(document) => updateEditorTab(paneId, tab.id, (current) => ({
                      ...current,
                      ...document,
                      connection: document.origin === "remote" ? current.connection : undefined,
                      dirty: false,
                    }))}
                  />
                )}
              </div>
            );
          });
          if (pane.tabs.length === 0 && paneVisible && paneId === "left") {
            surfaces.push(
              <div {...surfaceProps(true)} key={`empty-${paneId}`}>
                <div className="network-tab">{renderPage("home")}</div>
              </div>,
            );
          }
          return surfaces;
        })}

        {dragging && !split && (
          <div
            className={`split-drop-zone ${dropTarget?.paneId === "right" ? "hot" : ""}`}
            style={{ gridColumn: 1, gridRow: 2 }}
          >
            <span>Drop to open on the right</span>
          </div>
        )}
      </div>

      {dragGhost && <div className="tab-drag-ghost" style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}>{dragGhost.title}</div>}

      {tabMenu && (() => {
        const tab = panes[tabMenu.paneId].tabs.find((item) => item.id === tabMenu.tabId);
        if (!tab) return null;
        const paneId = tabMenu.paneId;
        const tabs = panes[paneId].tabs;
        const index = tabs.findIndex((item) => item.id === tab.id);
        const loose = (list: WorkspaceTab[]) => list.filter((item) => !item.pinned).map((item) => item.id);
        const path = tabFilePath(tab);
        const rel = relativePath(tab);
        const local = tab.kind === "editor" && tab.origin === "local" && !!tab.path;
        const run = (action: () => void) => () => { setTabMenu(null); action(); };
        const item = (label: string, action: () => void, opts: { hint?: string; disabled?: boolean } = {}) => (
          <button type="button" role="menuitem" disabled={opts.disabled} onClick={run(action)}>
            <span>{label}</span>{opts.hint && <kbd>{opts.hint}</kbd>}
          </button>
        );
        return (
          <div className="tab-menu-backdrop" onMouseDown={() => setTabMenu(null)} onContextMenu={(event) => { event.preventDefault(); setTabMenu(null); }}>
            <div className="tab-menu" role="menu" style={{ left: tabMenu.x, top: tabMenu.y }} onMouseDown={(event) => event.stopPropagation()}>
              {item("Close", () => closeMany(paneId, [tab.id]), { hint: "Ctrl+W" })}
              {item("Close Others", () => closeMany(paneId, loose(tabs.filter((other) => other.id !== tab.id))), { disabled: loose(tabs.filter((other) => other.id !== tab.id)).length === 0 })}
              {item("Close to the Right", () => closeMany(paneId, loose(tabs.slice(index + 1))), { disabled: loose(tabs.slice(index + 1)).length === 0 })}
              {item("Close Saved", () => closeMany(paneId, loose(tabs.filter((other) => !(other.kind === "editor" && other.dirty)))), { disabled: loose(tabs.filter((other) => !(other.kind === "editor" && other.dirty))).length === 0 })}
              {item("Close All", () => closeMany(paneId, loose(tabs)), { disabled: loose(tabs).length === 0 })}
              <div className="menu-sep" role="separator" />
              {item("Copy Path", () => void copyText(path ?? ""), { disabled: !path })}
              {item("Copy Relative Path", () => void copyText(rel ?? ""), { disabled: !rel })}
              <div className="menu-sep" role="separator" />
              {item("Reveal in File Explorer", () => { if (path) void revealItemInDir(path).catch((reason) => onNotice(`Could not reveal file: ${String(reason)}`)); }, { disabled: !local || !isTauriApp() })}
              {item("Reveal in Explorer View", () => { if (path) onRevealInExplorer?.(path); }, { disabled: !local })}
              <div className="menu-sep" role="separator" />
              {item(tab.pinned ? "Unpin" : "Pin", () => togglePin(paneId, tab.id))}
              <div className="menu-sep" role="separator" />
              {item("Split Right", () => moveTab(paneId, tab.id, "right"), { disabled: paneId === "right" })}
              <div className="tab-menu-sub" onMouseEnter={() => setSubmenuOpen(true)} onMouseLeave={() => setSubmenuOpen(false)}>
                <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={submenuOpen} onClick={() => setSubmenuOpen((value) => !value)}>
                  <span>Split &amp; Move</span><span aria-hidden="true">›</span>
                </button>
                {submenuOpen && (
                  <div className="tab-menu tab-submenu" role="menu">
                    {item("Move to Left Pane", () => moveTab(paneId, tab.id, "left"), { disabled: paneId === "left" })}
                    {item("Move to Right Pane", () => moveTab(paneId, tab.id, "right"), { disabled: paneId === "right" })}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}


      <input
        ref={browserFileRef}
        className="hidden"
        type="file"
        accept={TEXT_FILE_EXTENSIONS.map((extension) => `.${extension}`).join(",")}
        onChange={(event) => void openBrowserFile(event)}
      />

      {remoteFileOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setRemoteFileOpen(false)}>
          <section className="modal remote-file-modal" role="dialog" aria-modal="true" aria-label="Open remote text file" onMouseDown={(event) => event.stopPropagation()}>
            <header className="modal-header">
              <h2>Open remote text file</h2>
              <button className="icon-button" type="button" onClick={() => setRemoteFileOpen(false)} aria-label="Close">
                <X size={16} />
              </button>
            </header>
            {sshHosts.length > 0 ? (
              <form className="form-grid" onSubmit={createRemoteFileTab}>
                <label>Saved host
                  <select value={remoteHostId} onChange={(event) => setRemoteHostId(event.target.value)} required>
                    {sshHosts.map((host) => <option value={host.id} key={host.id}>{host.name} · {host.address}</option>)}
                  </select>
                </label>
                <label>Remote file path
                  <input value={remotePath} onChange={(event) => setRemotePath(event.target.value)} placeholder="/etc/ssh/sshd_config" required />
                </label>
                <small className="remote-file-note">
                  SFTP requires a trusted host key and key or SSH-agent authentication. Load encrypted keys into ssh-agent first.
                </small>
                {remoteError && <p className="scan-error" role="alert">{remoteError}</p>}
                <div className="modal-actions">
                  <button type="button" onClick={() => setRemoteFileOpen(false)}>Cancel</button>
                  <button className="primary" type="submit" disabled={!selectedHostExists}>Open file</button>
                </div>
              </form>
            ) : (
              <div className="form-grid">
                <p>No saved hosts yet. Add a host before opening a remote file.</p>
                <div className="modal-actions">
                  <button type="button" onClick={() => setRemoteFileOpen(false)}>Cancel</button>
                  <button className="primary" type="button" onClick={() => { setRemoteFileOpen(false); onAddHost(); }}>Add host</button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
});
