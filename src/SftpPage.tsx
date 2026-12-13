import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Channel, invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FilePen,
  Download,
  ExternalLink,
  File as FileIcon,
  Folder,
  FolderPlus,
  HardDrive,
  Link2Off,
  Pencil,
  Plug,
  RefreshCw,
  Server,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { WorkspaceHost } from "./workspaceTypes";
import type { TerminalConnection } from "./TerminalView";

type Side = "local" | "remote";

interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number;
  modified: number | null;
  permissions: string | null;
}

interface Listing {
  path: string;
  parent: string | null;
  entries: FileEntry[];
}

interface TransferEvent {
  kind: "progress";
  bytesDone: number;
  bytesTotal: number;
  filesDone: number;
  filesTotal: number;
  current: string;
}

interface TransferState {
  id: string;
  label: string;
  event: TransferEvent | null;
  error?: string;
  done?: boolean;
}

interface PaneState {
  listing: Listing | null;
  selected: Set<string>;
  loading: boolean;
  error: string | null;
}

type Prompt =
  | { kind: "trust"; fingerprint: string }
  | { kind: "password" }
  | { kind: "passphrase" }
  | { kind: "text"; title: string; label: string; initial: string; action: string; resolve: (value: string | null) => void }
  | { kind: "confirm"; title: string; message: string; action: string; resolve: (value: boolean) => void };

const EMPTY_PANE: PaneState = { listing: null, selected: new Set(), loading: false, error: null };
const SEPARATOR = /[\\/]/;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

function formatDate(seconds: number | null): string {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

function errorText(error: unknown): string {
  return typeof error === "string" ? error : error instanceof Error ? error.message : "Something went wrong.";
}

function joinPath(side: Side, dir: string, name: string): string {
  if (side === "remote") return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
  const separator = dir.includes("\\") ? "\\" : "/";
  return dir.endsWith("\\") || dir.endsWith("/") ? `${dir}${name}` : `${dir}${separator}${name}`;
}

interface HoverState {
  from: Side | null;
  overSide: Side | null;
  overDir: string | null;
}

interface DragGhost extends HoverState {
  x: number;
  y: number;
  label: string;
}

export function SftpPage({
  hosts,
  request,
  onOpenRemoteText,
  onOpenFullSftp,
  onClose,
  compact = false,
}: {
  hosts: WorkspaceHost[];
  request: { hostId: string; nonce: number };
  onOpenRemoteText: (connection: TerminalConnection, path: string) => void;
  onOpenFullSftp?: () => void;
  onClose?: () => void;
  compact?: boolean;
}) {
  const sshHosts = useMemo(() => hosts.filter((host) => host.protocol === "ssh"), [hosts]);
  const [hostId, setHostId] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [local, setLocal] = useState<PaneState>(EMPTY_PANE);
  const [remote, setRemote] = useState<PaneState>(EMPTY_PANE);
  const [localPathInput, setLocalPathInput] = useState("");
  const [remotePathInput, setRemotePathInput] = useState("");
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [secret, setSecret] = useState("");
  const [transfer, setTransfer] = useState<TransferState | null>(null);
  const sessionRef = useRef<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [dragGhost, setDragGhost] = useState<DragGhost | null>(null);
  const [osHover, setOsHover] = useState<HoverState | null>(null);
  const suppressClick = useRef(false);
  const connectedHostRef = useRef("");
  const handledNonce = useRef(0);
  const pendingConnect = useRef(false);
  const anchors = useRef<Record<Side, string | null>>({ local: null, remote: null });

  const host = sshHosts.find((item) => item.id === (compact && request.hostId ? request.hostId : hostId)) ?? null;

  useEffect(() => {
    if (!hostId && sshHosts.length) setHostId(sshHosts[0].id);
    if (hostId && !sshHosts.some((item) => item.id === hostId)) setHostId(sshHosts[0]?.id ?? "");
  }, [sshHosts, hostId]);

  const setPane = useCallback((side: Side, update: (pane: PaneState) => PaneState) => {
    (side === "local" ? setLocal : setRemote)(update);
  }, []);

  // Back/forward history per pane.
  const [history, setHistory] = useState<Record<Side, { stack: string[]; index: number }>>({ local: { stack: [], index: -1 }, remote: { stack: [], index: -1 } });
  const historyMove = useRef<Side | null>(null);
  const pushHistory = useCallback((side: Side, path: string) => {
    if (historyMove.current === side) { historyMove.current = null; return; }
    setHistory((current) => {
      const entry = current[side];
      if (entry.stack[entry.index] === path) return current;
      const stack = [...entry.stack.slice(0, entry.index + 1), path];
      return { ...current, [side]: { stack, index: stack.length - 1 } };
    });
  }, []);

  const loadLocal = useCallback(async (path: string) => {
    setPane("local", (pane) => ({ ...pane, loading: true, error: null }));
    try {
      const listing = await invoke<Listing>("sftp_local_list", { path });
      setLocal({ listing, selected: new Set(), loading: false, error: null });
      setLocalPathInput(listing.path);
      pushHistory("local", listing.path);
    } catch (error) {
      setPane("local", (pane) => ({ ...pane, loading: false, error: errorText(error) }));
    }
  }, [setPane, pushHistory]);

  const loadRemote = useCallback(async (path: string, session = sessionRef.current) => {
    if (!session) return;
    setPane("remote", (pane) => ({ ...pane, loading: true, error: null }));
    try {
      const listing = await invoke<Listing>("sftp_list", { sessionId: session, path });
      if (sessionRef.current !== session) return;
      setRemote({ listing, selected: new Set(), loading: false, error: null });
      setRemotePathInput(listing.path);
      pushHistory("remote", listing.path);
    } catch (error) {
      setPane("remote", (pane) => ({ ...pane, loading: false, error: errorText(error) }));
    }
  }, [setPane, pushHistory]);

  useEffect(() => {
    void loadLocal("~");
  }, [loadLocal]);

  // Close the SSH connection when the page is closed.
  useEffect(() => () => {
    const id = sessionRef.current;
    if (id) void invoke("sftp_disconnect", { sessionId: id }).catch(() => undefined);
  }, []);

  const disconnect = useCallback(async () => {
    const id = sessionRef.current;
    sessionRef.current = null;
    setSessionId(null);
    connectedHostRef.current = "";
    setRemote(EMPTY_PANE);
    setRemotePathInput("");
    setStatus(null);
    if (id) await invoke("sftp_disconnect", { sessionId: id }).catch(() => undefined);
  }, []);

  const connect = useCallback(async (
    options: { password?: string; passphrase?: string; trust?: boolean } = {},
    targetHost: WorkspaceHost | null = host,
  ) => {
    if (!targetHost) return;
    const host = targetHost;
    setConnecting(true);
    setStatus(`Connecting to ${host.address}…`);
    try {
      if (sessionRef.current) await disconnect();
      const result = await invoke<{ sessionId: string; home: string }>("sftp_connect", {
        host: host.address,
        username: host.username,
        port: host.port,
        hostId: host.id,
        authMethod: host.authMethod,
        privateKeyPath: host.privateKeyPath ?? null,
        password: options.password ?? null,
        passphrase: options.passphrase ?? null,
        trustNewHost: options.trust ?? false,
      });
      sessionRef.current = result.sessionId;
      connectedHostRef.current = host.id;
      setSessionId(result.sessionId);
      setStatus(`Connected to ${host.name}`);
      await loadRemote(result.home, result.sessionId);
    } catch (error) {
      const message = errorText(error);
      setStatus(null);
      if (message.startsWith("HOST_KEY_UNKNOWN:")) {
        setPrompt({ kind: "trust", fingerprint: message.slice("HOST_KEY_UNKNOWN:".length) });
      } else if (message === "PASSWORD_REQUIRED") {
        setSecret("");
        setPrompt({ kind: "password" });
      } else if (message === "PASSPHRASE_REQUIRED") {
        setSecret("");
        setPrompt({ kind: "passphrase" });
      } else {
        setStatus(message);
      }
    } finally {
      setConnecting(false);
    }
  }, [host, disconnect, loadRemote]);

  const pane = (side: Side) => (side === "local" ? local : remote);
  const refresh = (side: Side) => {
    const listing = pane(side).listing;
    if (side === "local") void loadLocal(listing?.path ?? "");
    else if (listing) void loadRemote(listing.path);
  };
  const stepHistory = (side: Side, delta: -1 | 1) => {
    const entry = history[side];
    const index = entry.index + delta;
    if (index < 0 || index >= entry.stack.length) return;
    historyMove.current = side;
    setHistory((current) => ({ ...current, [side]: { ...current[side], index } }));
    if (side === "local") void loadLocal(entry.stack[index]); else void loadRemote(entry.stack[index]);
  };
  const navigate = (side: Side, path: string) => (side === "local" ? void loadLocal(path) : void loadRemote(path));

  const select = (side: Side, entry: FileEntry, event: ReactMouseEvent) => {
    const listing = pane(side).listing;
    if (!listing) return;
    setPane(side, (current) => {
      const next = new Set(current.selected);
      if (event.shiftKey && anchors.current[side]) {
        const names = listing.entries.map((item) => item.path);
        const from = names.indexOf(anchors.current[side] as string);
        const to = names.indexOf(entry.path);
        if (from >= 0 && to >= 0) {
          next.clear();
          names.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((path) => next.add(path));
        }
      } else if (event.ctrlKey || event.metaKey) {
        if (next.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
        anchors.current[side] = entry.path;
      } else {
        next.clear();
        next.add(entry.path);
        anchors.current[side] = entry.path;
      }
      return { ...current, selected: next };
    });
  };

  const selectedEntries = (side: Side) => {
    const current = pane(side);
    return current.listing?.entries.filter((entry) => current.selected.has(entry.path)) ?? [];
  };

  const ask = (title: string, label: string, initial: string, action: string) =>
    new Promise<string | null>((resolve) => {
      setSecret(initial);
      setPrompt({ kind: "text", title, label, initial, action, resolve });
    });
  const confirm = (title: string, message: string, action: string) =>
    new Promise<boolean>((resolve) => setPrompt({ kind: "confirm", title, message, action, resolve }));

  const runOperation = async (side: Side, work: () => Promise<void>) => {
    try {
      await work();
      refresh(side);
    } catch (error) {
      setPane(side, (current) => ({ ...current, error: errorText(error) }));
    }
  };

  const makeFolder = async (side: Side) => {
    const listing = pane(side).listing;
    if (!listing || (side === "local" && !listing.path)) return;
    const name = (await ask("New folder", "Folder name", "", "Create"))?.trim();
    if (!name) return;
    const path = joinPath(side, listing.path, name);
    await runOperation(side, () =>
      side === "local"
        ? invoke("sftp_local_mkdir", { path })
        : invoke("sftp_mkdir", { sessionId, path }),
    );
  };

  const renameSelected = async (side: Side) => {
    const [entry] = selectedEntries(side);
    const listing = pane(side).listing;
    if (!entry || !listing || selectedEntries(side).length !== 1) return;
    const name = (await ask("Rename", "New name", entry.name, "Rename"))?.trim();
    if (!name || name === entry.name || SEPARATOR.test(name)) return;
    const to = joinPath(side, listing.path, name);
    await runOperation(side, () =>
      side === "local"
        ? invoke("sftp_local_rename", { from: entry.path, to })
        : invoke("sftp_rename", { sessionId, from: entry.path, to }),
    );
  };

  const deleteSelected = async (side: Side) => {
    const entries = selectedEntries(side);
    if (!entries.length) return;
    const what = entries.length === 1 ? `"${entries[0].name}"` : `${entries.length} items`;
    const place = side === "remote" ? "on the server" : "from this computer";
    if (!(await confirm("Delete", `Permanently delete ${what} ${place}? This cannot be undone.`, "Delete"))) return;
    await runOperation(side, async () => {
      for (const entry of entries) {
        if (side === "local") await invoke("sftp_local_delete", { path: entry.path, isDir: entry.isDir });
        else await invoke("sftp_delete", { sessionId, path: entry.path, isDir: entry.isDir && !entry.isSymlink });
      }
    });
  };

  const startTransfer = async (direction: "upload" | "download", paths: string[], destination: string) => {
    if (!sessionId || !paths.length || transfer && !transfer.done && !transfer.error) return;
    const id = `transfer-${Date.now()}`;
    const label = direction === "upload" ? "Uploading" : "Downloading";
    setTransfer({ id, label, event: null });
    const channel = new Channel<TransferEvent>();
    channel.onmessage = (event) => setTransfer((current) => (current?.id === id ? { ...current, event } : current));
    try {
      if (direction === "upload") {
        await invoke("sftp_upload", { sessionId, transferId: id, localPaths: paths, remoteDir: destination, onEvent: channel });
      } else {
        await invoke("sftp_download", { sessionId, transferId: id, remotePaths: paths, localDir: destination, onEvent: channel });
      }
      setTransfer((current) => (current?.id === id ? { ...current, done: true } : current));
      refresh(direction === "upload" ? "remote" : "local");
    } catch (error) {
      setTransfer((current) => (current?.id === id ? { ...current, error: errorText(error) } : current));
      refresh(direction === "upload" ? "remote" : "local");
    }
  };

  const upload = () => {
    const entries = selectedEntries("local");
    if (remote.listing) void startTransfer("upload", entries.map((entry) => entry.path), remote.listing.path);
  };
  const download = () => {
    const entries = selectedEntries("remote");
    if (!entries.length) return;
    void (async () => {
      const picked = await openDialog({ multiple: false, directory: true, title: "Choose download folder" });
      if (typeof picked === "string") void startTransfer("download", entries.map((entry) => entry.path), picked);
    })();
  };

  const openRemoteInEditor = (entry?: FileEntry) => {
    if (!host || !entry || entry.isDir) return;
    onOpenRemoteText({
      hostId: host.id,
      host: host.address,
      username: host.username,
      port: host.port,
      label: host.name,
      protocol: "ssh",
      authMethod: host.authMethod,
      privateKeyPath: host.privateKeyPath,
      sftpSessionId: sessionId ?? undefined,
    }, entry.path);
  };
  const uploadFromPicker = async () => {
    if (!remote.listing) return;
    const picked = await openDialog({ multiple: true, directory: false, title: "Choose files to upload" });
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (paths.length) void startTransfer("upload", paths, remote.listing.path);
  };

  const cancelTransfer = () => {
    if (transfer) void invoke("sftp_cancel_transfer", { transferId: transfer.id });
  };

  const closePrompt = () => {
    setPrompt((current) => {
      if (current?.kind === "text") current.resolve(null);
      if (current?.kind === "confirm") current.resolve(false);
      return null;
    });
  };

  const submitPrompt = () => {
    const current = prompt;
    if (!current) return;
    setPrompt(null);
    if (current.kind === "trust") void connect({ trust: true });
    else if (current.kind === "password") void connect({ password: secret });
    else if (current.kind === "passphrase") void connect({ passphrase: secret });
    else if (current.kind === "text") current.resolve(secret);
    else current.resolve(true);
    setSecret("");
  };

  // ---- Drag and drop (pointer based: HTML5 drag and drop does not work with native file drop on) ----
  const latest = useRef<{
    panes: Record<Side, PaneState>;
    sessionId: string | null;
    dropItems: (from: Side, items: FileEntry[], over: HoverState) => Promise<void>;
    uploadPaths: (paths: string[], dir: string | null) => void;
  }>(null as never);
  latest.current = {
    panes: { local, remote },
    sessionId,
    dropItems: async (from, items, over) => {
      if (!over.overSide || !items.length) return;
      const current = latest.current;
      if (over.overSide === from) {
        // Dropping onto a folder in the same pane moves the items into it.
        const folder = over.overDir;
        if (!folder || items.some((item) => item.path === folder)) return;
        await runOperation(from, async () => {
          for (const item of items) {
            const to = joinPath(from, folder, item.name);
            if (from === "local") await invoke("sftp_local_rename", { from: item.path, to });
            else await invoke("sftp_rename", { sessionId: current.sessionId, from: item.path, to });
          }
        });
        return;
      }
      if (!current.sessionId) return;
      const paths = items.map((item) => item.path);
      if (from === "local") {
        const destination = over.overDir ?? current.panes.remote.listing?.path;
        if (destination) void startTransfer("upload", paths, destination);
      } else {
        const destination = over.overDir ?? current.panes.local.listing?.path;
        if (destination) void startTransfer("download", paths, destination);
      }
    },
    uploadPaths: (paths, dir) => {
      const destination = dir ?? latest.current.panes.remote.listing?.path;
      if (!latest.current.sessionId || !destination) {
        setStatus("Connect to a host first, then drop files onto the remote pane.");
        return;
      }
      void startTransfer("upload", paths, destination);
    },
  };

  const locate = (x: number, y: number): HoverState => {
    const element = document.elementFromPoint(x, y);
    const paneElement = element?.closest<HTMLElement>("[data-pane]") ?? null;
    const dirElement = element?.closest<HTMLElement>("[data-dir-path]") ?? null;
    return {
      from: null,
      overSide: (paneElement?.dataset.pane as Side | undefined) ?? null,
      overDir: dirElement && paneElement?.contains(dirElement) ? dirElement.dataset.dirPath ?? null : null,
    };
  };

  const beginDrag = (side: Side, entry: FileEntry, event: ReactPointerEvent) => {
    if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.metaKey) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;
    let items: FileEntry[] = [];
    const onMove = (moveEvent: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 6) return;
        dragging = true;
        const current = latest.current.panes[side];
        const selected = current.listing?.entries.filter((item) => current.selected.has(item.path)) ?? [];
        items = selected.some((item) => item.path === entry.path) ? selected : [entry];
        if (items.length === 1) setPane(side, (pane) => ({ ...pane, selected: new Set([entry.path]) }));
      }
      const over = locate(moveEvent.clientX, moveEvent.clientY);
      setDragGhost({ ...over, from: side, x: moveEvent.clientX, y: moveEvent.clientY, label: items.length === 1 ? items[0].name : `${items.length} items` });
    };
    const finish = (upEvent: PointerEvent | null) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (!dragging) return;
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      setDragGhost(null);
      if (upEvent) void latest.current.dropItems(side, items, locate(upEvent.clientX, upEvent.clientY));
    };
    const onUp = (upEvent: PointerEvent) => finish(upEvent);
    const onCancel = () => finish(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  // Files dragged in from Explorer: dropping on the remote pane (or a folder in it) uploads them.
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    const locateNative = (position: { x: number; y: number }) => {
      const ratio = window.devicePixelRatio || 1;
      const x = position.x / ratio;
      const y = position.y / ratio;
      const inPage = pageRef.current !== null && document.elementFromPoint(x, y)?.closest(".sftp-page") === pageRef.current;
      return inPage ? locate(x, y) : null;
    };
    getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "leave") {
        setOsHover(null);
        return;
      }
      const over = locateNative(payload.position);
      if (payload.type === "drop") {
        setOsHover(null);
        if (over?.overSide === "remote") latest.current.uploadPaths(payload.paths, over.overDir);
        else if (over?.overSide === "local") setStatus("Drop files onto the remote pane to upload them.");
      } else {
        setOsHover(over);
      }
    }).then((fn) => { if (cancelled) fn(); else unlisten = fn; });
    return () => { cancelled = true; unlisten?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "SFTP" button on a terminal: select that host and connect right away.
  useEffect(() => {
    if (request.nonce === handledNonce.current) return;
    handledNonce.current = request.nonce;
    const targetHost = sshHosts.find((item) => item.id === request.hostId);
    if (!targetHost) {
      setStatus("That host is not a saved SSH host.");
      return;
    }
    pendingConnect.current = true;
    setHostId(request.hostId);
    if (sessionRef.current && connectedHostRef.current === targetHost.id) return;
    pendingConnect.current = false;
    void connect({}, targetHost);
  }, [request, sshHosts]);

  useEffect(() => {
    if (!pendingConnect.current || connecting || !host || host.id !== request.hostId) return;
    pendingConnect.current = false;
  }, [host, request, connecting]);

  const hover: HoverState | null = dragGhost ?? osHover;

  const renderPane = (side: Side) => {
    const state = pane(side);
    const listing = state.listing;
    const connected = side === "local" || Boolean(sessionId);
    const selection = selectedEntries(side);
    const canTransfer = Boolean(sessionId) && Boolean(local.listing?.path) && Boolean(remote.listing);
    const pathInput = side === "local" ? localPathInput : remotePathInput;
    const setPathInput = side === "local" ? setLocalPathInput : setRemotePathInput;
    return (
      <section data-pane={side} className={`sftp-pane ${hover?.overSide === side && hover.from !== side ? "drop-target" : ""}`} aria-label={side === "local" ? "Local files" : "Remote files"}>
        <header className="sftp-pane-head">
          <span className="sftp-pane-title">
            {side === "local" ? <HardDrive size={14} /> : <Server size={14} />}
            {side === "local" ? "This computer" : host?.name ?? "Remote"}
          </span>
          <div className="sftp-pane-actions">
            {side === "local" ? (
              <button type="button" title="Upload selected to the server" disabled={!canTransfer || !selection.length} onClick={upload}>
                <Upload size={14} /> Upload
              </button>
            ) : (
              <>
                <button type="button" title="Open selected file in the text editor" disabled={selection.length !== 1 || selection[0].isDir} onClick={() => openRemoteInEditor(selection[0])}>
                  <Pencil size={14} /> Open
                </button>
                {!compact && (
                  <button type="button" title="Download selected to the local folder" disabled={!canTransfer || !selection.length} onClick={download}>
                    <Download size={14} /> Download
                  </button>
                )}
              </>
            )}
          </div>
        </header>
        <div className="sftp-pathbar">
          <button type="button" title="Back" disabled={!connected || history[side].index <= 0} onClick={() => stepHistory(side, -1)}><ChevronLeft size={14} /></button>
          <button type="button" title="Forward" disabled={!connected || history[side].index >= history[side].stack.length - 1} onClick={() => stepHistory(side, 1)}><ChevronRight size={14} /></button>
          <button type="button" title="Parent folder" disabled={!connected || !listing || (!listing.parent && listing.parent !== "")} onClick={() => listing && listing.parent !== null && navigate(side, listing.parent)}>
            <ChevronUp size={14} />
          </button>
          <input
            value={pathInput}
            disabled={!connected}
            spellCheck={false}
            aria-label={`${side} path`}
            onChange={(event) => setPathInput(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && navigate(side, pathInput)}
          />
          <button type="button" title="Refresh" disabled={!connected || !listing} onClick={() => refresh(side)}><RefreshCw size={14} /></button>
          <button type="button" title="New folder" disabled={!connected || !listing || (side === "local" && !listing.path)} onClick={() => void makeFolder(side)}><FolderPlus size={14} /></button>
          <button type="button" title="Rename" disabled={selection.length !== 1} onClick={() => void renameSelected(side)}><Pencil size={14} /></button>
          {side === "remote" && (
            <button type="button" title="Edit file in the text editor" disabled={selection.length !== 1 || selection[0].isDir} onClick={() => openRemoteInEditor(selection[0])}><FilePen size={14} /></button>
          )}
          <button type="button" title="Delete" disabled={!selection.length} onClick={() => void deleteSelected(side)}><Trash2 size={14} /></button>
        </div>
        <div className="sftp-table-head">
          <span>Name</span><span>Size</span><span>Modified</span>{side === "remote" && <span>Mode</span>}
        </div>
        <div className={`sftp-list ${side}`} role="listbox" aria-multiselectable="true">
          {!connected && (compact ? (
            <div className="sftp-empty">
              <p>{connecting ? status ?? "Connecting…" : status ?? "Not connected."}</p>
              {!connecting && host && <button type="button" className="sftp-connect" onClick={() => void connect()}><Plug size={14} /> {status ? "Retry" : "Connect"}</button>}
            </div>
          ) : <div className="sftp-empty">Choose a host above and press Connect.</div>)}
          {connected && state.loading && !listing && <div className="sftp-empty">Loading…</div>}
          {state.error && <div className="sftp-error" role="alert">{state.error}</div>}
          {listing && !listing.entries.length && !state.error && <div className="sftp-empty">This folder is empty.</div>}
          {listing?.entries.map((entry) => (
            <div
              key={entry.path}
              role="option"
              aria-selected={state.selected.has(entry.path)}
              className={`sftp-row ${state.selected.has(entry.path) ? "selected" : ""} ${entry.isDir && hover?.overDir === entry.path && hover.overSide === side ? "drop-row" : ""} ${side === "remote" ? "with-mode" : ""}`}
              data-dir-path={entry.isDir ? entry.path : undefined}
              onPointerDown={(event) => beginDrag(side, entry, event)}
              onClick={(event) => { if (!suppressClick.current) select(side, entry, event); }}
              onDoubleClick={() => {
                if (entry.isDir) navigate(side, entry.path);
                else if (side === "local" && sessionId && remote.listing) void startTransfer("upload", [entry.path], remote.listing.path);
                else if (side === "remote") openRemoteInEditor(entry);
              }}
              title={entry.isDir ? entry.path : side === "remote" ? "Double-click to open in the text editor" : "Double-click to transfer"}
            >
              <span className="sftp-name">{entry.isDir ? <Folder size={14} className="dir" /> : <FileIcon size={14} />}<span>{entry.name}</span></span>
              <span>{entry.isDir ? "" : formatSize(entry.size)}</span>
              <span>{formatDate(entry.modified)}</span>
              {side === "remote" && <span className="mono">{entry.permissions ?? ""}</span>}
            </div>
          ))}
        </div>
      </section>
    );
  };

  const percent = transfer?.event && transfer.event.bytesTotal > 0
    ? Math.min(100, Math.round((transfer.event.bytesDone / transfer.event.bytesTotal) * 100))
    : transfer?.done ? 100 : 0;

  return (
    <div className={`feature-page sftp-page${compact ? " sftp-compact" : ""}`} ref={pageRef}>
      <div className="sftp-toolbar">
        {!compact && <h1>SFTP</h1>}
        {!compact && (
          <select aria-label="Host" value={hostId} disabled={connecting || Boolean(sessionId)} onChange={(event) => setHostId(event.target.value)}>
            {!sshHosts.length && <option value="">No saved SSH hosts</option>}
            {sshHosts.map((item) => (
              <option key={item.id} value={item.id}>{item.name} — {item.username}@{item.address}:{item.port}</option>
            ))}
          </select>
        )}
        {!compact && (sessionId ? (
          <button type="button" className="sftp-connect" onClick={() => void disconnect()}><Link2Off size={14} /> Disconnect</button>
        ) : (
          <button type="button" className="primary sftp-connect" disabled={!host || connecting} onClick={() => void connect()}>
            <Plug size={14} /> {connecting ? "Connecting…" : "Connect"}
          </button>
        ))}
        {compact && host && (
          <span className="sftp-compact-host">{host.name}</span>
        )}
        {sessionId && compact && (
          <>
            <button type="button" className="sftp-connect" disabled={!remote.listing} onClick={() => void uploadFromPicker()} title="Pick files from anywhere on this computer">
              <Upload size={14} /> Upload
            </button>
            <button type="button" className="sftp-connect" disabled={!remote.listing || selectedEntries("remote").length === 0} onClick={download} title="Download selected files">
              <Download size={14} /> Download
            </button>
          </>
        )}
        {sessionId && !compact && (
          <button type="button" className="sftp-connect" disabled={!remote.listing} onClick={() => void uploadFromPicker()} title="Pick files from anywhere on this computer">
            <Upload size={14} /> Upload files…
          </button>
        )}
        {compact && onClose && (
          <button type="button" className="sftp-connect sftp-close" title="Close SFTP panel" aria-label="Close SFTP panel" onClick={onClose}><X size={14} /></button>
        )}
        {!compact && status && <span className={`sftp-status ${sessionId ? "ok" : ""}`} role="status">{status}</span>}
      </div>
      {!sshHosts.length && <p className="sftp-hint">Save an SSH host first (Home → New host), then pick it here.</p>}
      <div className={`sftp-panes${compact ? " sftp-panes-remote-only" : ""}`}>
        {!compact && renderPane("local")}
        {renderPane("remote")}
      </div>
      {transfer && (
        <div className={`sftp-transfer ${transfer.error ? "failed" : ""}`}>
          <div className="sftp-transfer-line">
            <span>
              {transfer.error
                ? transfer.error
                : transfer.done
                  ? `Finished — ${transfer.event?.filesTotal ?? 0} file(s), ${formatSize(transfer.event?.bytesTotal ?? 0)}`
                  : `${transfer.label} ${transfer.event?.current ?? ""} (${transfer.event?.filesDone ?? 0}/${transfer.event?.filesTotal ?? 0} files, ${formatSize(transfer.event?.bytesDone ?? 0)} of ${formatSize(transfer.event?.bytesTotal ?? 0)})`}
            </span>
            {!transfer.done && !transfer.error ? (
              <button type="button" onClick={cancelTransfer}>Cancel</button>
            ) : (
              <button type="button" aria-label="Dismiss" onClick={() => setTransfer(null)}><X size={14} /></button>
            )}
          </div>
          {!transfer.error && <div className="sftp-bar"><div style={{ width: `${percent}%` }} /></div>}
        </div>
      )}
      <p className="sftp-footnote"><ArrowUp size={11} /><ArrowDown size={11} /> Drop files or folders from Explorer to upload · double-click a file to edit · use Download to choose a local destination · folders transfer recursively</p>
      {compact && onOpenFullSftp && (
        <button type="button" className="sftp-full-page-button" onClick={onOpenFullSftp}>
          <ExternalLink size={12} /> Open main SFTP tab (local + remote)
        </button>
      )}
      {dragGhost && <div className="sftp-drag-ghost" style={{ left: dragGhost.x + 14, top: dragGhost.y + 14 }}>{dragGhost.label}</div>}
      {prompt && (
        <div className="modal-backdrop" onMouseDown={closePrompt}>
          <form
            className="modal sftp-modal"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => { event.preventDefault(); submitPrompt(); }}
          >
            <div className="modal-header">
              <strong>
                {prompt.kind === "trust" ? "Trust this host?" : prompt.kind === "password" ? "Password required" : prompt.kind === "passphrase" ? "Key passphrase" : prompt.title}
              </strong>
              <button type="button" className="icon-button" aria-label="Close" onClick={closePrompt}><X size={14} /></button>
            </div>
            <div className="sftp-modal-body">
              {prompt.kind === "trust" && (
                <>
                  <p>Iridium has not connected to <b>{host?.address}</b> before. Confirm this SHA-256 host key fingerprint matches your server, then it will be saved to <code>~/.ssh/known_hosts</code>.</p>
                  <code className="sftp-fingerprint">{prompt.fingerprint}</code>
                </>
              )}
              {(prompt.kind === "password" || prompt.kind === "passphrase") && (
                <label>
                  {prompt.kind === "password" ? `Password for ${host?.username}@${host?.address}` : "Passphrase for the selected private key"}
                  <input type="password" autoFocus value={secret} onChange={(event) => setSecret(event.target.value)} />
                  <small>Used for this connection only; it is not saved.</small>
                </label>
              )}
              {prompt.kind === "text" && (
                <label>
                  {prompt.label}
                  <input autoFocus value={secret} spellCheck={false} onChange={(event) => setSecret(event.target.value)} />
                </label>
              )}
              {prompt.kind === "confirm" && <p>{prompt.message}</p>}
            </div>
            <div className="modal-actions">
              <button type="button" onClick={closePrompt}>Cancel</button>
              <button type="submit" className="primary">
                {prompt.kind === "trust" ? "Trust and connect" : prompt.kind === "password" || prompt.kind === "passphrase" ? "Connect" : prompt.action}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
