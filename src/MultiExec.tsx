import { useEffect, useRef, useState } from "react";
import { Cable, CornerDownLeft, Send, SquareTerminal, TerminalSquare, X } from "lucide-react";
import type { OpenTerminalInfo } from "./WorkspaceView";
import "./overlays.css";

const HISTORY_KEY = "iridium.multiexecHistory";

function loadHistory(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function MultiExec({
  terminals,
  onSend,
  onClose,
}: {
  terminals: OpenTerminalInfo[];
  onSend: (tabIds: string[], text: string) => Promise<number>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(terminals.map((item) => item.tabId)));
  const [command, setCommand] = useState("");
  const [pressEnter, setPressEnter] = useState(true);
  const [history, setHistory] = useState(loadHistory);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggle = (tabId: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(tabId)) next.delete(tabId);
      else next.add(tabId);
      return next;
    });
  const allSelected = terminals.length > 0 && selected.size === terminals.length;
  const count = terminals.filter((item) => selected.has(item.tabId)).length;

  const send = async () => {
    const text = command.replace(/\r?\n/g, "\r");
    if (!text.trim() || count === 0 || busy) return;
    setBusy(true);
    setResult("");
    const ids = terminals.filter((item) => selected.has(item.tabId)).map((item) => item.tabId);
    const sent = await onSend(ids, pressEnter ? `${text}\r` : text);
    setBusy(false);
    setResult(sent === ids.length ? `Sent to ${sent} ${sent === 1 ? "session" : "sessions"}.` : `Sent to ${sent} of ${ids.length} sessions; the rest have ended.`);
    const next = [command, ...history.filter((item) => item !== command)].slice(0, 8);
    setHistory(next);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* history is optional */ }
    setCommand("");
    inputRef.current?.focus();
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="modal multiexec" role="dialog" aria-modal="true" aria-label="MultiExec" onMouseDown={(event) => event.stopPropagation()}>
        <header className="host-dialog-header">
          <span className="host-dialog-badge"><TerminalSquare size={20} /></span>
          <div>
            <h2>MultiExec</h2>
            <p>Type a command once and run it in several terminals.</p>
          </div>
          <button className="host-dialog-close" type="button" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </header>

        <div className="multiexec-body">
          {terminals.length === 0 ? (
            <div className="multiexec-empty">
              <SquareTerminal size={22} />
              <strong>No running terminals</strong>
              <span>Open a local terminal or connect to a host, then come back.</span>
            </div>
          ) : (
            <>
              <div className="multiexec-heading">
                <h3>Sessions <em>{count} of {terminals.length} selected</em></h3>
                <button type="button" onClick={() => setSelected(allSelected ? new Set() : new Set(terminals.map((item) => item.tabId)))}>{allSelected ? "Clear all" : "Select all"}</button>
              </div>
              <div className="multiexec-list">
                {terminals.map((item) => (
                  <label key={item.tabId} className={selected.has(item.tabId) ? "checked" : ""}>
                    <input type="checkbox" checked={selected.has(item.tabId)} onChange={() => toggle(item.tabId)} />
                    <span className="multiexec-check" aria-hidden="true" />
                    {item.kind === "local" ? <SquareTerminal size={14} /> : <Cable size={14} />}
                    <strong>{item.title}</strong>
                    <small>{item.kind === "local" ? "Local" : item.kind.toUpperCase()}</small>
                  </label>
                ))}
              </div>

              <label className="multiexec-command">
                <span>Command</span>
                <textarea
                  ref={inputRef}
                  rows={3}
                  value={command}
                  onChange={(event) => setCommand(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  placeholder="uptime"
                  spellCheck={false}
                />
              </label>
              {history.length > 0 && (
                <div className="multiexec-history" aria-label="Recent commands">
                  {history.slice(0, 4).map((item) => (
                    <button key={item} type="button" title={item} onClick={() => { setCommand(item); inputRef.current?.focus(); }}>{item}</button>
                  ))}
                </div>
              )}
              <label className="hd-check">
                <input type="checkbox" checked={pressEnter} onChange={(event) => setPressEnter(event.target.checked)} />
                <span>Press Enter after the command</span>
              </label>
              {result && <p className="multiexec-result" role="status">{result}</p>}
            </>
          )}
        </div>

        <footer className="host-dialog-footer">
          <button type="button" className="hd-ghost" onClick={onClose}>Close</button>
          <span />
          {terminals.length > 0 && (
            <button type="button" className="hd-primary" disabled={busy || count === 0 || !command.trim()} onClick={() => void send()}>
              <Send size={14} />Run on {count} {count === 1 ? "session" : "sessions"}<kbd><CornerDownLeft size={10} /></kbd>
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
