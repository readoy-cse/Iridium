import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  File as FileIcon,
  FileCode,
  FileText,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  X,
} from "lucide-react";

export interface ExplorerEntry {
  name: string;
  path: string;
  isDir: boolean;
}

type Editing =
  | { kind: "rename"; path: string }
  | { kind: "new"; parent: string; isDir: boolean }
  | null;

type MenuState = { x: number; y: number; entry: ExplorerEntry | null } | null;

const CODE_EXTENSIONS = new Set([
  "js", "jsx", "ts", "tsx", "rs", "py", "sh", "ps1", "html", "css", "json", "xml", "sql", "yaml", "yml", "toml",
]);

export function baseName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function parentOf(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : path;
}

function entryGlyph(entry: ExplorerEntry, open: boolean) {
  if (entry.isDir) return open ? <FolderOpen size={15} /> : <Folder size={15} />;
  const extension = entry.name.split(".").pop()?.toLowerCase() ?? "";
  if (CODE_EXTENSIONS.has(extension)) return <FileCode size={15} />;
  if (["txt", "md", "log"].includes(extension)) return <FileText size={15} />;
  return <FileIcon size={15} />;
}

function samePath(a: string | null | undefined, b: string | null | undefined) {
  if (!a || !b) return false;
  const normalise = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return normalise(a) === normalise(b);
}

export function FileExplorer({
  root,
  activePath,
  onOpenFolder,
  onCloseFolder,
  onOpenFile,
  onRenamed,
  onDeleted,
  onNotice,
  onClose,
}: {
  root: string | null;
  activePath: string | null;
  onOpenFolder: () => void;
  onCloseFolder: () => void;
  onOpenFile: (path: string) => void;
  onRenamed: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
  onNotice: (message: string) => void;
  onClose: () => void;
}) {
  const [children, setChildren] = useState<Record<string, ExplorerEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [menu, setMenu] = useState<MenuState>(null);
  const [rootOpen, setRootOpen] = useState(true);
  const [loadError, setLoadError] = useState("");
  const treeRef = useRef<HTMLDivElement>(null);
  const editingRef = useRef<Editing>(null);
  editingRef.current = editing;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const load = useCallback(async (path: string) => {
    try {
      const entries = await invoke<ExplorerEntry[]>("list_directory", { path });
      setChildren((current) => ({ ...current, [path]: entries }));
      return true;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      if (path === root) setLoadError(message);
      else onNotice(message);
      return false;
    }
  }, [root, onNotice]);

  const refreshAll = useCallback(async () => {
    if (!root) return;
    setLoadError("");
    const next = [root, ...expandedRef.current];
    await Promise.all(next.map((path) => load(path)));
  }, [root, load]);

  useEffect(() => {
    setChildren({});
    setExpanded(new Set());
    setSelected(null);
    setEditing(null);
    setLoadError("");
    if (root) void load(root);
  }, [root]);

  useEffect(() => {
    if (!root) return;
    const onFocus = () => void refreshAll();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [root, refreshAll]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", (event) => event.key === "Escape" && close(), { once: true });
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  const toggleDir = async (entry: ExplorerEntry) => {
    const next = new Set(expanded);
    if (next.has(entry.path)) {
      next.delete(entry.path);
      setExpanded(next);
      return;
    }
    if (!children[entry.path]) await load(entry.path);
    next.add(entry.path);
    setExpanded(next);
  };

  const expandDir = async (path: string) => {
    if (!children[path]) await load(path);
    setExpanded((current) => new Set(current).add(path));
  };

  const activate = (entry: ExplorerEntry) => {
    setSelected(entry.path);
    if (entry.isDir) void toggleDir(entry);
    else onOpenFile(entry.path);
  };

  const targetDirectory = (entry: ExplorerEntry | null) => {
    if (!root) return "";
    const base = entry ?? (selected ? findEntry(selected) : null);
    if (!base) return root;
    return base.isDir ? base.path : parentOf(base.path);
  };

  const findEntry = (path: string): ExplorerEntry | null => {
    for (const list of Object.values(children)) {
      const found = list.find((item) => item.path === path);
      if (found) return found;
    }
    return null;
  };

  const startCreate = async (isDir: boolean, entry: ExplorerEntry | null = null) => {
    const parent = targetDirectory(entry);
    if (!parent) return;
    setRootOpen(true);
    if (parent !== root) await expandDir(parent);
    setEditing({ kind: "new", parent, isDir });
  };

  const commitEdit = async (value: string) => {
    const current = editingRef.current;
    editingRef.current = null;
    setEditing(null);
    const name = value.trim();
    if (!current || !name) return;
    try {
      if (current.kind === "new") {
        const created = await invoke<string>("create_entry", { parent: current.parent, name, isDir: current.isDir });
        await load(current.parent);
        setSelected(created);
        if (!current.isDir) onOpenFile(created);
      } else {
        if (name === baseName(current.path)) return;
        const renamed = await invoke<string>("rename_entry", { path: current.path, newName: name });
        const parent = parentOf(current.path);
        await load(parent);
        setExpanded((state) => {
          const next = new Set<string>();
          const prefix = current.path.replace(/\\/g, "/");
          state.forEach((item) => {
            const normal = item.replace(/\\/g, "/");
            next.add(normal === prefix || normal.startsWith(`${prefix}/`) ? renamed + item.slice(current.path.length) : item);
          });
          return next;
        });
        setSelected(renamed);
        onRenamed(current.path, renamed);
      }
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const remove = async (entry: ExplorerEntry) => {
    const message = entry.isDir
      ? `Delete folder "${entry.name}" and everything in it? This cannot be undone.`
      : `Delete "${entry.name}"? This cannot be undone.`;
    if (!window.confirm(message)) return;
    try {
      await invoke("delete_entry", { path: entry.path });
      await load(parentOf(entry.path));
      onDeleted(entry.path);
      if (selected === entry.path) setSelected(null);
    } catch (reason) {
      onNotice(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      onNotice("Path copied");
    } catch {
      onNotice("Could not copy the path.");
    }
  };

  // Rows currently visible, used for keyboard navigation.
  const visibleRows = useMemo(() => {
    const rows: ExplorerEntry[] = [];
    const walk = (path: string) => {
      for (const entry of children[path] ?? []) {
        rows.push(entry);
        if (entry.isDir && expanded.has(entry.path)) walk(entry.path);
      }
    };
    if (root && rootOpen) walk(root);
    return rows;
  }, [children, expanded, root, rootOpen]);

  const onTreeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const index = visibleRows.findIndex((row) => row.path === selected);
    const current = index >= 0 ? visibleRows[index] : null;
    const select = (row: ExplorerEntry | undefined) => {
      if (!row) return;
      setSelected(row.path);
      treeRef.current?.querySelector(`[data-path="${CSS.escape(row.path)}"]`)?.scrollIntoView({ block: "nearest" });
    };
    switch (event.key) {
      case "ArrowDown": event.preventDefault(); select(visibleRows[Math.min(index + 1, visibleRows.length - 1)]); break;
      case "ArrowUp": event.preventDefault(); select(visibleRows[Math.max(index - 1, 0)]); break;
      case "ArrowRight":
        if (current?.isDir) { event.preventDefault(); if (!expanded.has(current.path)) void toggleDir(current); else select(visibleRows[index + 1]); }
        break;
      case "ArrowLeft":
        if (current?.isDir && expanded.has(current.path)) { event.preventDefault(); void toggleDir(current); }
        else if (current) { event.preventDefault(); select(findEntry(parentOf(current.path)) ?? undefined); }
        break;
      case "Enter": if (current) { event.preventDefault(); activate(current); } break;
      case "F2": if (current) { event.preventDefault(); setEditing({ kind: "rename", path: current.path }); } break;
      case "Delete": if (current) { event.preventDefault(); void remove(current); } break;
    }
  };

  const renderInput = (depth: number, initial: string, isDir: boolean, isNew: boolean) => (
    <div className="explorer-row editing" style={{ paddingLeft: 8 + depth * 12 }}>
      <span className="explorer-twisty" />
      <span className="explorer-glyph">{isNew ? (isDir ? <Folder size={15} /> : <FileIcon size={15} />) : null}</span>
      <input
        autoFocus
        className="explorer-input"
        defaultValue={initial}
        aria-label={isNew ? (isDir ? "New folder name" : "New file name") : "New name"}
        onFocus={(event) => {
          const dot = initial.lastIndexOf(".");
          event.currentTarget.setSelectionRange(0, !isNew && !isDir && dot > 0 ? dot : initial.length);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") void commitEdit(event.currentTarget.value);
          if (event.key === "Escape") { editingRef.current = null; setEditing(null); }
        }}
        onBlur={(event) => void commitEdit(event.currentTarget.value)}
      />
    </div>
  );

  const renderLevel = (path: string, depth: number) => {
    const list = children[path] ?? [];
    const creating = editing?.kind === "new" && editing.parent === path ? editing : null;
    return (
      <>
        {creating?.isDir && renderInput(depth, "", true, true)}
        {list.map((entry) => {
          const open = entry.isDir && expanded.has(entry.path);
          const isRenaming = editing?.kind === "rename" && editing.path === entry.path;
          return (
            <div key={entry.path}>
              {isRenaming ? renderInput(depth, entry.name, entry.isDir, false) : (
                <div
                  className={`explorer-row${selected === entry.path ? " selected" : ""}${!entry.isDir && samePath(activePath, entry.path) ? " open" : ""}`}
                  style={{ paddingLeft: 8 + depth * 12 }}
                  data-path={entry.path}
                  role="treeitem"
                  aria-expanded={entry.isDir ? open : undefined}
                  title={entry.path}
                  onClick={() => activate(entry)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setSelected(entry.path);
                    setMenu({ x: event.clientX, y: event.clientY, entry });
                  }}
                >
                  <span className="explorer-twisty">{entry.isDir ? (open ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : null}</span>
                  <span className={`explorer-glyph${entry.isDir ? " dir" : ""}`}>{entryGlyph(entry, open)}</span>
                  <span className="explorer-name">{entry.name}</span>
                </div>
              )}
              {open && renderLevel(entry.path, depth + 1)}
            </div>
          );
        })}
        {creating && !creating.isDir && renderInput(depth, "", false, true)}
      </>
    );
  };

  if (!root) {
    return (
      <div className="explorer">
        <header className="explorer-title"><span>Explorer</span>
          <button className="icon-button" type="button" title="Close panel" aria-label="Close Explorer" onClick={onClose}><X size={14} /></button>
        </header>
        <div className="explorer-empty">
          <p>You have not yet opened a folder.</p>
          <button className="primary" type="button" onClick={onOpenFolder}>Open Folder</button>
          <p className="explorer-hint">You can also drag and drop a folder or file anywhere in the window.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="explorer">
      <header className="explorer-title"><span>Explorer</span>
        <button className="icon-button" type="button" title="Close panel" aria-label="Close Explorer" onClick={onClose}><X size={14} /></button>
      </header>
      <div className="explorer-section-head" onClick={() => setRootOpen((v) => !v)}>
        <span className="explorer-twisty">{rootOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
        <strong title={root}>{baseName(root)}</strong>
        <div className="explorer-actions" onClick={(event) => event.stopPropagation()}>
          <button type="button" title="New File" aria-label="New File" onClick={() => void startCreate(false)}><FilePlus2 size={14} /></button>
          <button type="button" title="New Folder" aria-label="New Folder" onClick={() => void startCreate(true)}><FolderPlus size={14} /></button>
          <button type="button" title="Refresh Explorer" aria-label="Refresh Explorer" onClick={() => void refreshAll()}><RefreshCw size={14} /></button>
          <button type="button" title="Collapse Folders in Explorer" aria-label="Collapse Folders" onClick={() => setExpanded(new Set())}><ChevronsDownUp size={14} /></button>
        </div>
      </div>
      {rootOpen && (
        <div
          className="explorer-tree"
          role="tree"
          tabIndex={0}
          ref={treeRef}
          onKeyDown={onTreeKey}
          onClick={(event) => { if (event.target === event.currentTarget) setSelected(null); }}
          onContextMenu={(event) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, entry: null }); }}
        >
          {loadError ? <p className="explorer-error" role="alert">{loadError}</p> : renderLevel(root, 0)}
          {!loadError && children[root]?.length === 0 && !editing && <p className="explorer-hint">This folder is empty.</p>}
        </div>
      )}
      {menu && (
        <div className="explorer-menu" role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(event) => event.stopPropagation()}>
          <button type="button" role="menuitem" onClick={() => { const m = menu; setMenu(null); void startCreate(false, m.entry); }}>New File</button>
          <button type="button" role="menuitem" onClick={() => { const m = menu; setMenu(null); void startCreate(true, m.entry); }}>New Folder</button>
          {menu.entry && <>
            <hr />
            <button type="button" role="menuitem" onClick={() => { const e = menu.entry!; setMenu(null); setEditing({ kind: "rename", path: e.path }); }}>Rename <kbd>F2</kbd></button>
            <button type="button" role="menuitem" onClick={() => { const e = menu.entry!; setMenu(null); void remove(e); }}>Delete <kbd>Del</kbd></button>
            <hr />
            <button type="button" role="menuitem" onClick={() => { const e = menu.entry!; setMenu(null); void copyPath(e.path); }}>Copy Path</button>
          </>}
          <hr />
          <button type="button" role="menuitem" onClick={() => { setMenu(null); onOpenFolder(); }}>Open Folder…</button>
          <button type="button" role="menuitem" onClick={() => { setMenu(null); onCloseFolder(); }}>Close Folder</button>
        </div>
      )}
    </div>
  );
}
