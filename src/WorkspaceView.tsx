import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  FileCode,
  Plus,
  SquareTerminal,
  X,
} from "lucide-react";
import { open as chooseOpen } from "@tauri-apps/plugin-dialog";
import { FileEditor } from "./FileEditor";
import { TerminalView, type LocalShell, type TerminalConnection } from "./TerminalView";
import type { AppearanceSettings } from "./appearance";
import type {
  EditorTab,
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

export interface WorkspaceViewHandle {
  openTerminal: (connection?: TerminalConnection, shell?: LocalShell) => void;
  openLocalFile: () => void;
  openRemoteFile: () => void;
  newTextFile: () => void;
  toggleSplit: () => void;
}

function isTauriApp() {
  return "__TAURI_INTERNALS__" in window;
}

function fileName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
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
    onNotice: (message: string) => void;
  }
>(function WorkspaceView({ appearance, hosts, visible, onSplitChange, onAddHost, onActivate, onNotice }, ref) {
  const [panes, setPanes] = useState<Record<PaneId, PaneState>>(initialPanes);
  const [activePaneId, setActivePaneId] = useState<PaneId>("left");
  const [split, setSplit] = useState(false);
  const [remoteFileOpen, setRemoteFileOpen] = useState(false);
  const [remoteHostId, setRemoteHostId] = useState("");
  const [remotePath, setRemotePath] = useState("");
  const [remotePaneId, setRemotePaneId] = useState<PaneId>("left");
  const [remoteError, setRemoteError] = useState("");
  const browserFileRef = useRef<HTMLInputElement>(null);
  const browserOpenPaneRef = useRef<PaneId>("left");
  const toggleSplit = useCallback(() => setSplit((current) => !current), []);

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
  const openTerminal = useCallback((connection?: TerminalConnection, paneId = activeVisiblePane, shell?: LocalShell) => {
    const shellTitle = shell === "pwsh" ? "PowerShell" : shell === "cmd" ? "Command Prompt" : shell === "wsl" ? "WSL" : "Local Terminal";
    addTab({
      id: crypto.randomUUID(),
      kind: "terminal",
      title: connection?.label ?? shellTitle,
      connection,
      shell,
    }, paneId);
  }, [activeVisiblePane, addTab]);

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
    setRemoteHostId(hosts[0]?.id ?? "");
    setRemotePath("");
    setRemoteError("");
    setRemoteFileOpen(true);
  }, [activeVisiblePane, hosts, onNotice]);

  useImperativeHandle(ref, () => ({
    openTerminal: (connection, shell) => openTerminal(connection, undefined, shell),
    openLocalFile: () => void openLocalFile(),
    openRemoteFile: () => openRemoteFile(),
    newTextFile: () => newTextFile(),
    toggleSplit,
  }), [newTextFile, openLocalFile, openRemoteFile, openTerminal, toggleSplit]);

  useEffect(() => onSplitChange(split), [onSplitChange, split]);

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

  const selectedHostExists = hosts.some((host) => host.id === remoteHostId);

  return (
    <div className="workspace-tabs">
      <div className={split ? "workspace-panes is-split" : "workspace-panes"}>
        {(["left", "right"] as const).map((paneId) => {
          const pane = panes[paneId];
          const paneVisible = paneId === "left" || split;
          return (
            <section
              className={`workspace-pane ${paneVisible ? "" : "workspace-pane-hidden"} ${activePaneId === paneId ? "focused" : ""}`}
              key={paneId}
              aria-label={paneId === "left" ? "Primary workspace pane" : "Secondary workspace pane"}
              onMouseDown={() => setActivePaneId(paneId)}
            >
              <div className="workspace-tab-strip" role="tablist" aria-label={`${paneId} workspace tabs`}>
                {pane.tabs.map((tab) => (
                  <div className={`workspace-tab ${pane.activeTabId === tab.id ? "active" : ""}`} key={tab.id}>
                    <button
                      className="workspace-tab-select"
                      type="button"
                      role="tab"
                      aria-selected={pane.activeTabId === tab.id}
                      title={tab.title}
                      onClick={() => selectTab(paneId, tab.id)}
                    >
                      {tab.kind === "editor" ? <FileCode /> : <SquareTerminal />}
                      <span>{tab.title}</span>
                      {tab.kind === "editor" && tab.dirty && <i aria-label="Unsaved changes" />}
                    </button>
                    <button
                      className="workspace-tab-close"
                      type="button"
                      title={`Close ${tab.title}`}
                      aria-label={`Close ${tab.title}`}
                      onClick={() => closeTab(paneId, tab.id)}
                    >
                      <X />
                    </button>
                  </div>
                ))}
                {pane.tabs.length === 0 && <span className="workspace-empty-label">{paneId === "left" ? "Primary pane" : "Right pane"}</span>}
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
              <div className="workspace-pane-content">
                {pane.tabs.map((tab) => {
                  const tabActive = pane.activeTabId === tab.id;
                  return (
                    <div className={`workspace-tab-surface ${tabActive ? "active" : ""}`} aria-hidden={!tabActive} key={tab.id}>
                      {tab.kind === "terminal" ? (
                        <TerminalView connection={tab.connection} shell={tab.shell} appearance={appearance} />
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
                })}
                {pane.tabs.length === 0 && (
                  <div className="workspace-empty">
                    <div className="workspace-empty-icon"><SquareTerminal /></div>
                    <h2>{paneId === "left" ? "Your workspace" : "Right pane"}</h2>
                    <p>Open a terminal or text file in this pane.</p>
                    <div>
                      <button type="button" onClick={() => openTerminal(undefined, paneId)}>New terminal</button>
                      <button type="button" onClick={() => void openLocalFile(paneId)}>Open file</button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>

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
            {hosts.length > 0 ? (
              <form className="form-grid" onSubmit={createRemoteFileTab}>
                <label>Saved host
                  <select value={remoteHostId} onChange={(event) => setRemoteHostId(event.target.value)} required>
                    {hosts.map((host) => <option value={host.id} key={host.id}>{host.name} · {host.address}</option>)}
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
