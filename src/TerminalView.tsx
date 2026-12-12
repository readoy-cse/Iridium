import { useEffect, useRef, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { FolderTree } from "lucide-react";
import { SearchAddon } from "@xterm/addon-search";
import {
  THEME_PRESETS,
  resolveCodeFont,
  type AppearanceSettings,
} from "./appearance";
import "@xterm/xterm/css/xterm.css";

interface TerminalOutput {
  session_id: string;
  data: string;
}

interface TerminalExit {
  session_id: string;
}

export interface TerminalConnection {
  hostId: string;
  host: string;
  username: string;
  port: number;
  label: string;
  protocol?: "ssh" | "telnet";
  authMethod: "agent" | "password" | "privateKey";
  privateKeyPath?: string;
  sftpSessionId?: string;
}

/** "pwsh" | "cmd" | "wsl", or the path of any installed shell. */
export type LocalShell = string;

function splitArgs(text: string): string[] {
  return (text.match(/"[^"]*"|\S+/g) ?? []).map((part) => part.replace(/^"|"$/g, ""));
}

function terminalTheme(appearance: AppearanceSettings) {
  const theme = THEME_PRESETS.find((preset) => preset.id === appearance.theme) ?? THEME_PRESETS[0];
  return {
    background: theme.terminal,
    foreground: "#e8edf4",
    cursor: appearance.accentColor,
    selectionBackground: `${appearance.accentColor}55`,
    scrollbarSliderBackground: "#8a96a82e",
    scrollbarSliderHoverBackground: "#8a96a855",
    scrollbarSliderActiveBackground: `${appearance.accentColor}99`,
  };
}

export function TerminalView({
  connection,
  shell,
  cwd,
  appearance,
  onSession,
  onOpenSftp,
}: {
  onOpenSftp?: (connection: TerminalConnection) => void;
  connection?: TerminalConnection;
  shell?: LocalShell;
  cwd?: string;
  appearance: AppearanceSettings;
  onSession?: (sessionId: string | null) => void;
}) {
  const onSessionRef = useRef(onSession);
  onSessionRef.current = onSession;
  const hostRef = useRef<HTMLDivElement>(null);
  const sessionIdRef = useRef("");
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [status, setStatus] = useState("Starting...");
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  const copySelection = async () => {
    const selection = terminalRef.current?.getSelection() ?? "";
    if (!selection) return;
    try {
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable.");
      await navigator.clipboard.writeText(selection);
      setStatus("Copied to clipboard");
    } catch (error) {
      setStatus(`Clipboard copy failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setContextMenu(null);
    }
  };

  const pasteClipboard = async () => {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable.");
      const text = await navigator.clipboard.readText();
      terminalRef.current?.paste(text);
    } catch (error) {
      setStatus(`Clipboard paste failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setContextMenu(null);
    }
  };

  const openContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    setContextMenu({
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 158)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 82)),
    });
  };

  useEffect(() => {
    if (!hostRef.current) return;
    if (!(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
      setStatus("Open in the Tauri desktop app");
      return;
    }

    const terminal = new Terminal({
      cursorBlink: appearance.cursorBlink,
      cursorStyle: appearance.cursorStyle,
      scrollback: appearance.scrollback,
      fontFamily: resolveCodeFont(appearance),
      fontSize: appearance.codeFontSize,
      theme: terminalTheme(appearance),
    });
    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(searchAddon);
    terminal.open(hostRef.current);
    fitAddon.fit();
    terminalRef.current = terminal;
    fitRef.current = fitAddon;

    const unlisteners: UnlistenFn[] = [];

    void (async () => {
      unlisteners.push(
        await listen<TerminalOutput>("terminal-output", (event) => {
          if (event.payload.session_id === sessionIdRef.current) {
            terminal.write(event.payload.data);
          }
        }),
      );
      unlisteners.push(
        await listen<TerminalExit>("terminal-exit", (event) => {
          if (event.payload.session_id === sessionIdRef.current) {
            setStatus("Shell exited");
          }
        }),
      );

      try {
        const telnet = connection?.protocol === "telnet";
        const sessionId = telnet
          ? await invoke<string>("create_telnet_terminal", { host: connection.host, port: connection.port })
          : connection
            ? await invoke<string>("create_ssh_terminal", {
                host: connection.host,
                username: connection.username,
                port: connection.port,
                hostId: connection.hostId,
                authMethod: connection.authMethod,
                privateKeyPath: connection.privateKeyPath,
              })
            : await (async () => {
              const chosen = (shell ?? appearance.defaultShell.trim()) || undefined;
              const args = chosen && chosen === appearance.defaultShell.trim() ? splitArgs(appearance.shellArgs) : [];
              return invoke<string>("create_terminal", { shell: chosen, shellArgs: args, cwd });
            })();
        sessionIdRef.current = sessionId;
        onSessionRef.current?.(sessionId);
        setStatus(telnet ? "Telnet connected" : connection ? "SSH process started" : "Shell running");
        await invoke("resize_terminal", {
          sessionId,
          cols: terminal.cols,
          rows: terminal.rows,
        });
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error));
      }
    })();

    const onData = terminal.onData((data) => {
      if (!sessionIdRef.current) return;
      void invoke("write_terminal", {
        sessionId: sessionIdRef.current,
        data,
      });
    });

    let frame = 0;
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!hostRef.current || hostRef.current.clientHeight === 0) return;
        fitRef.current?.fit();
        if (sessionIdRef.current) {
          void invoke("resize_terminal", {
            sessionId: sessionIdRef.current,
            cols: terminal.cols,
            rows: terminal.rows,
          });
        }
      });
    });
    resizeObserver.observe(hostRef.current);

    return () => {
      cancelAnimationFrame(frame);
      onData.dispose();
      resizeObserver.disconnect();
      onSessionRef.current?.(null);
      for (const unlisten of unlisteners) unlisten();
      if (sessionIdRef.current) {
        void invoke("close_terminal", { sessionId: sessionIdRef.current });
      }
      terminal.dispose();
      terminalRef.current = null;
    };
  }, [connection]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.fontFamily = resolveCodeFont(appearance);
    terminal.options.fontSize = appearance.codeFontSize;
    terminal.options.cursorStyle = appearance.cursorStyle;
    terminal.options.cursorBlink = appearance.cursorBlink;
    terminal.options.scrollback = appearance.scrollback;
    terminal.options.theme = terminalTheme(appearance);
    fitRef.current?.fit();
  }, [appearance.accentColor, appearance.codeFontSize, appearance.theme, appearance.cursorStyle, appearance.cursorBlink, appearance.scrollback]);

  return (
    <div className="terminal-panel">
      <div className="terminal-toolbar">
        <span>{connection ? `${connection.protocol === "telnet" ? "Telnet" : "SSH"} · ${connection.label}` : "Local Terminal"}</span>
        <span className="terminal-toolbar-right">
          {connection && connection.protocol !== "telnet" && onOpenSftp && (
            <button type="button" className="terminal-sftp-button" title="Open SFTP for this host and connect" onClick={() => onOpenSftp(connection)}>
              <FolderTree size={13} /> SFTP
            </button>
          )}
          <span className="status">{status}</span>
        </span>
      </div>
      <div className="terminal-host" ref={hostRef} onContextMenu={openContextMenu} />
      {contextMenu && (
        <div
          className="terminal-context-backdrop"
          onMouseDown={() => setContextMenu(null)}
          onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
        >
          <div
            className="terminal-context-menu"
            role="menu"
            aria-label="Terminal context menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button type="button" role="menuitem" disabled={!terminalRef.current?.hasSelection()} onClick={() => void copySelection()}>Copy</button>
            <button type="button" role="menuitem" onClick={() => void pasteClipboard()}>Paste</button>
          </div>
        </div>
      )}
    </div>
  );
}
