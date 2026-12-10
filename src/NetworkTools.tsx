import { Channel, invoke } from "@tauri-apps/api/core";
import { Check, CircleAlert, Copy, History, LoaderCircle, Monitor, Search, Server, ShieldCheck, Square } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";

import { Banner, errorText, fmtMs, isTauriApp, latencyClass, NET_TOOLS, type NetTool, Stats } from "./netShared";

type OpenPort = {
  port: number;
  service: string | null;
  description: string | null;
  process: string | null;
  pid: number | null;
};
type PortScanResult = {
  address: string;
  isLocal: boolean;
  startPort: number;
  endPort: number;
  durationMs: number;
  scanned: number;
  cancelled: boolean;
  openPorts: OpenPort[];
};
type ScanProgress = { scanned: number; total: number; newOpen: number[] };
type ScanLive = { scanned: number; total: number; open: number[] };
type PingReply = { seq: number; ms: number; ttl: number | null };
type PingSummary = {
  address: string;
  sent: number;
  received: number;
  lossPercent: number;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  cancelled: boolean;
};
type TraceHop = { hop: number; address: string | null; probes: (number | null)[]; avgMs: number | null };
type TraceSummary = { address: string; hops: number; reached: boolean; cancelled: boolean };

type ScanState = PortScanResult & { target: string };
type PingState = { target: string; count: number; replies: PingReply[]; summary: PingSummary | null };
type TraceState = { target: string; hops: TraceHop[]; summary: TraceSummary | null };

const PORT_RANGE_PRESETS = [
  { label: "Well-known", start: 1, end: 1024 },
  { label: "Dev servers", start: 3000, end: 3999 },
  { label: "Apps", start: 5000, end: 5999 },
  { label: "Alt web", start: 8000, end: 8999 },
  { label: "All ports", start: 1, end: 65535 },
];
const PING_COUNTS = [4, 10, 20];

function ScanResults({ data }: { data: ScanState }) {
  const local = data.isLocal;
  return (
    <>
      {data.cancelled && (
        <Banner tone="info">
          Stopped after {data.scanned.toLocaleString()} of {(data.endPort - data.startPort + 1).toLocaleString()} ports (up to about port {data.startPort + Math.max(0, data.scanned - 1)}). Results below cover the ports checked so far.
        </Banner>
      )}
      <Stats items={[
        { label: "Host", value: data.target },
        { label: "Address", value: data.address },
        { label: "Open ports", value: String(data.openPorts.length), tone: "accent" },
        { label: "Range", value: `${data.startPort}–${data.endPort}` },
        { label: "Time", value: data.durationMs >= 60000 ? `${Math.floor(data.durationMs / 60000)} min ${Math.round((data.durationMs % 60000) / 1000)} s` : `${(data.durationMs / 1000).toFixed(1)} s` },
      ]} />
      {data.openPorts.length === 0 ? (
        <div className="net-empty">
          <ShieldCheck size={24} />
          <strong>No open TCP ports</strong>
          <span>Nothing answered on ports {data.startPort}–{data.endPort}. Try another range.</span>
        </div>
      ) : (
        <div className={`net-table scan${local ? " local" : ""}`} role="table" aria-label="Open ports">
          <div className="net-row head" role="row">
            <span role="columnheader">Port</span>
            <span role="columnheader">Service</span>
            <span role="columnheader">Used for</span>
            {local && <span role="columnheader">Process</span>}
          </div>
          {data.openPorts.map((item) => (
            <div className="net-row" role="row" key={item.port}>
              <span role="cell"><code className="net-badge">{item.port}</code></span>
              <span role="cell" className="net-strong">{item.service ?? <em>Unknown</em>}</span>
              <span role="cell" className="net-soft">{item.description ?? "No common service is registered for this port."}</span>
              {local && (
                <span role="cell" className="net-process">
                  {item.process ?? (item.pid !== null ? "Unknown process" : "—")}
                  {item.pid !== null && <small>PID {item.pid}</small>}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="net-footnote">
        {local
          ? "Process is the program listening on this computer. Service names are the usual use of each port number."
          : "Service names are the usual use of each port number; the remote host may run something else on it."}
      </p>
    </>
  );
}

function PingResults({ data, running }: { data: PingState; running: boolean }) {
  const { replies, summary } = data;
  const times = replies.map((reply) => reply.ms);
  const max = Math.max(1, ...times);
  const min = times.length ? Math.min(...times) : null;
  const avg = times.length ? times.reduce((sum, value) => sum + value, 0) / times.length : null;
  const sent = summary?.sent ?? data.count;
  const lost = Math.max(0, sent - replies.length);
  const loss = summary ? summary.lossPercent : null;
  const lossTone = loss === null ? undefined : loss === 0 ? "good" : loss < 100 ? "mid" : "bad";

  return (
    <>
      <Stats items={[
        { label: "Host", value: data.target },
        { label: "Address", value: summary?.address ?? "—" },
        { label: "Replies", value: `${replies.length} / ${sent}`, tone: "accent" },
        { label: "Loss", value: loss === null ? "—" : `${Math.round(loss)}%`, tone: lossTone },
        { label: "Min", value: fmtMs(min) },
        { label: "Avg", value: fmtMs(avg) },
        { label: "Max", value: fmtMs(times.length ? Math.max(...times) : null) },
      ]} />

      {summary && !running && (
        summary.cancelled ? <Banner tone="info">Stopped after {replies.length} {replies.length === 1 ? "reply" : "replies"}.</Banner>
          : replies.length === 0 ? <Banner tone="warn">No replies. The host may be offline, unreachable, or blocking ping (ICMP).</Banner>
          : lost === 0 ? <Banner tone="ok">All {sent} packets answered, average {fmtMs(avg)}.</Banner>
          : <Banner tone="warn">{lost} of {sent} packets got no reply ({Math.round(summary.lossPercent)}% loss).</Banner>
      )}

      <div className="net-bars" role="img" aria-label="Latency of each reply">
        {replies.map((reply) => (
          <div key={reply.seq} className={`net-bar ${latencyClass(reply.ms)}`} style={{ height: `${Math.max(8, (reply.ms / max) * 100)}%` }} title={`#${reply.seq}: ${fmtMs(reply.ms)}`} />
        ))}
        {Array.from({ length: lost }, (_, index) => (
          <div key={`gap-${index}`} className={`net-bar ${running ? "pending" : "lost"}`} title={running ? "Waiting" : "No reply"} />
        ))}
      </div>

      {replies.length > 0 && (
        <div className="net-table ping" role="table" aria-label="Ping replies">
          <div className="net-row head" role="row">
            <span role="columnheader">#</span><span role="columnheader">Time</span><span role="columnheader">TTL</span><span role="columnheader">Latency</span>
          </div>
          {replies.map((reply) => (
            <div className="net-row" role="row" key={reply.seq}>
              <span role="cell" className="net-soft">{reply.seq}</span>
              <span role="cell" className={`net-strong ${latencyClass(reply.ms)}`}>{fmtMs(reply.ms)}</span>
              <span role="cell" className="net-soft">{reply.ttl ?? "—"}</span>
              <span role="cell"><span className="net-meter"><i className={latencyClass(reply.ms)} style={{ width: `${Math.max(3, (reply.ms / max) * 100)}%` }} /></span></span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function TraceResults({ data, running }: { data: TraceState; running: boolean }) {
  const { hops, summary } = data;
  const max = Math.max(1, ...hops.map((hop) => hop.avgMs ?? 0));
  const last = hops[hops.length - 1];

  return (
    <>
      <Stats items={[
        { label: "Host", value: data.target },
        { label: "Address", value: summary?.address ?? "—" },
        { label: "Hops", value: String(hops.length), tone: "accent" },
        { label: "Status", value: running ? "Tracing…" : summary?.cancelled ? "Stopped" : summary?.reached ? "Reached" : "Finished", tone: !running && summary?.reached ? "good" : undefined },
        { label: "Last hop", value: fmtMs(last?.avgMs) },
      ]} />

      {summary && !running && (
        summary.cancelled ? <Banner tone="info">Stopped at hop {summary.hops}.</Banner>
          : summary.reached ? <Banner tone="ok">Reached {summary.address} in {summary.hops} {summary.hops === 1 ? "hop" : "hops"}.</Banner>
          : <Banner tone="warn">The trace ended without reaching {summary.address}. Routers or firewalls on the way often drop these probes.</Banner>
      )}

      {hops.length > 0 && (
        <div className="net-table trace" role="table" aria-label="Route hops">
          <div className="net-row head" role="row">
            <span role="columnheader">Hop</span>
            <span role="columnheader">Address</span>
            <span role="columnheader" className="probe">Probe 1</span>
            <span role="columnheader" className="probe">Probe 2</span>
            <span role="columnheader" className="probe">Probe 3</span>
            <span role="columnheader">Average</span>
          </div>
          {hops.map((hop) => (
            <div className={`net-row${hop.address ? "" : " silent"}`} role="row" key={hop.hop}>
              <span role="cell"><code className="net-badge small">{hop.hop}</code></span>
              <span role="cell" className="net-address">{hop.address ?? "No response"}</span>
              {[0, 1, 2].map((index) => (
                <span role="cell" className="net-soft probe" key={index}>{hop.probes[index] === undefined ? "" : hop.probes[index] === null ? "*" : fmtMs(hop.probes[index])}</span>
              ))}
              <span role="cell" className="net-avg">
                {hop.avgMs === null ? <span className="net-soft">—</span> : (
                  <>
                    <span className={`net-strong ${latencyClass(hop.avgMs)}`}>{fmtMs(hop.avgMs)}</span>
                    <span className="net-meter"><i className={latencyClass(hop.avgMs)} style={{ width: `${Math.max(3, (hop.avgMs / max) * 100)}%` }} /></span>
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
      {running && hops.length === 0 && <p className="net-footnote">Waiting for the first hop…</p>}
    </>
  );
}

const RECENT_KEY = "iridium.netTargets";
const MAX_RECENT = 6;

function loadRecent(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export type QuickHost = { name: string; address: string };

type QuickTarget = { value: string; label: string; kind: "local" | "host" | "recent" };

export default function NetworkTools({ tool, hosts }: { tool: NetTool; hosts: QuickHost[] }) {
  const [target, setTarget] = useState("localhost");
  const [startPort, setStartPort] = useState("1");
  const [endPort, setEndPort] = useState("1024");
  const [pingCount, setPingCount] = useState(4);
  const [running, setRunning] = useState<NetTool | null>(null);
  const [error, setError] = useState("");
  const [scan, setScan] = useState<ScanState | null>(null);
  const [scanLive, setScanLive] = useState<ScanLive | null>(null);
  const [ping, setPing] = useState<PingState | null>(null);
  const [trace, setTrace] = useState<TraceState | null>(null);
  const [copied, setCopied] = useState(false);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const runningRef = useRef<NetTool | null>(null);

  // Leaving the page must not leave a ping or traceroute running in the background.
  useEffect(() => () => {
    if (runningRef.current && runningRef.current !== "scan" && isTauriApp()) void invoke("cancel_network_tool");
  }, []);

  // Each tool starts with a clean slate when it is picked in the side panel.
  useEffect(() => {
    setError("");
    setCopied(false);
  }, [tool]);

  const active = NET_TOOLS.find((item) => item.id === tool) ?? NET_TOOLS[0];
  const runningTool = NET_TOOLS.find((item) => item.id === running);
  const busyElsewhere = running !== null && running !== tool;
  const stoppable = running === tool;

  const quickTargets = useMemo(() => {
    const seen = new Set<string>();
    const list: QuickTarget[] = [];
    const add = (value: string, label: string, kind: QuickTarget["kind"]) => {
      const key = value.trim().toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      list.push({ value: value.trim(), label, kind });
    };
    add("localhost", "This computer", "local");
    hosts.slice(0, 6).forEach((host) => add(host.address, host.name || host.address, "host"));
    recent.forEach((value) => add(value, value, "recent"));
    return list;
  }, [hosts, recent]);

  const remember = (host: string) => {
    setRecent((current) => {
      const next = [host, ...current.filter((item) => item.toLowerCase() !== host.toLowerCase())].slice(0, MAX_RECENT);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        /* storage may be unavailable; recents are optional */
      }
      return next;
    });
  };

  const finish = () => {
    runningRef.current = null;
    setRunning(null);
  };

  const run = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (running) return;
    setError("");
    setCopied(false);
    const host = target.trim();

    if (!isTauriApp()) {
      setError("Network tools are available in the desktop app only.");
      return;
    }
    if (tool === "scan") {
      const first = Number(startPort);
      const last = Number(endPort);
      const isPort = (value: number) => Number.isInteger(value) && value >= 1 && value <= 65535;
      if (!isPort(first) || !isPort(last) || first > last) {
        setError("Enter a valid port range from 1 to 65535.");
        return;
      }
    }

    runningRef.current = tool;
    setRunning(tool);
    try {
      if (tool === "scan") {
        setScan(null);
        setScanLive({ scanned: 0, total: Number(endPort) - Number(startPort) + 1, open: [] });
        const channel = new Channel<ScanProgress>();
        channel.onmessage = (progress) =>
          setScanLive((current) => current && {
            scanned: progress.scanned,
            total: progress.total,
            open: progress.newOpen.length ? [...current.open, ...progress.newOpen].sort((a, b) => a - b) : current.open,
          });
        const result = await invoke<PortScanResult>("scan_ports", { target: host, startPort: Number(startPort), endPort: Number(endPort), onProgress: channel });
        setScan({ ...result, target: host });
      } else if (tool === "ping") {
        setPing({ target: host, count: pingCount, replies: [], summary: null });
        const channel = new Channel<PingReply>();
        channel.onmessage = (reply) => setPing((current) => current && { ...current, replies: [...current.replies, reply] });
        const summary = await invoke<PingSummary>("ping_host", { target: host, count: pingCount, onReply: channel });
        setPing((current) => current && { ...current, summary });
      } else {
        setTrace({ target: host, hops: [], summary: null });
        const channel = new Channel<TraceHop>();
        channel.onmessage = (hop) => setTrace((current) => current && { ...current, hops: [...current.hops, hop] });
        const summary = await invoke<TraceSummary>("trace_route", { target: host, onHop: channel });
        setTrace((current) => current && { ...current, summary });
      }
      remember(host);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setScanLive(null);
      finish();
    }
  };

  const stop = () => {
    if (isTauriApp()) void invoke("cancel_network_tool");
  };

  const report = (): string => {
    if (tool === "scan" && scan) {
      return [
        `Port scan of ${scan.target} (${scan.address}), ports ${scan.startPort}-${scan.endPort}${scan.cancelled ? ` (stopped after ${scan.scanned} ports)` : ""}`,
        ...scan.openPorts.map((item) => [item.port, item.service ?? "Unknown", item.description ?? "", item.process ? `${item.process} (PID ${item.pid})` : ""].join("\t")),
      ].join("\n");
    }
    if (tool === "ping" && ping) {
      return [
        `Ping ${ping.target}${ping.summary ? ` (${ping.summary.address})` : ""}`,
        ...ping.replies.map((reply) => `#${reply.seq}\t${fmtMs(reply.ms)}\tTTL ${reply.ttl ?? "-"}`),
        ping.summary ? `${ping.summary.received}/${ping.summary.sent} received, ${Math.round(ping.summary.lossPercent)}% loss, avg ${fmtMs(ping.summary.avgMs)}` : "",
      ].filter(Boolean).join("\n");
    }
    if (tool === "trace" && trace) {
      return [
        `Traceroute to ${trace.target}${trace.summary ? ` (${trace.summary.address})` : ""}`,
        ...trace.hops.map((hop) => `${hop.hop}\t${hop.address ?? "*"}\t${hop.probes.map((probe) => (probe === null ? "*" : fmtMs(probe))).join("\t")}`),
      ].join("\n");
    }
    return "";
  };

  const hasResult = tool === "scan" ? scan !== null : tool === "ping" ? ping !== null : trace !== null;
  const showScanProgress = running === "scan" && tool === "scan";
  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(report());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy to the clipboard.");
    }
  };

  const runLabel = tool === "scan" ? "Scan" : tool === "ping" ? "Ping" : "Trace";
  const ActiveIcon = active.icon;
  const trimmedTarget = target.trim().toLowerCase();

  return (
    <div className="feature-page net-page">
      <header className="net-header">
        <span className="net-header-icon"><ActiveIcon size={22} /></span>
        <div className="net-header-text">
          <span className="net-eyebrow">Network Tools</span>
          <h1>{active.label}</h1>
          <p>{active.blurb}</p>
        </div>
        {running === tool && <span className="net-live"><LoaderCircle size={13} className="spin" />Running</span>}
      </header>

      {busyElsewhere && runningTool && (
        <div className="net-banner info">
          <LoaderCircle size={14} className="spin" />
          <span>{runningTool.label} is still running. Stop it to start {active.label.toLowerCase()}.</span>
          <button type="button" onClick={stop}>Stop</button>
        </div>
      )}

      <form className="net-panel" onSubmit={(event) => void run(event)}>
        <div className={`net-fields ${tool}`}>
          <label className="net-target">Target host
            <input value={target} onChange={(event) => setTarget(event.target.value)} placeholder="localhost, 192.168.1.10, example.com" spellCheck={false} required />
          </label>
          {tool === "scan" && (
            <>
              <label>From port
                <input type="number" min="1" max="65535" value={startPort} onChange={(event) => setStartPort(event.target.value)} required />
              </label>
              <label>To port
                <input type="number" min="1" max="65535" value={endPort} onChange={(event) => setEndPort(event.target.value)} required />
              </label>
            </>
          )}
          {tool === "ping" && (
            <div className="net-count" role="group" aria-label="Number of pings">
              <span>Packets</span>
              <div>
                {PING_COUNTS.map((count) => (
                  <button key={count} type="button" className={pingCount === count ? "active" : ""} aria-pressed={pingCount === count} onClick={() => setPingCount(count)}>{count}</button>
                ))}
              </div>
            </div>
          )}
          {stoppable ? (
            <button className="net-run stop" type="button" onClick={stop}><Square size={13} fill="currentColor" />Stop</button>
          ) : (
            <button className="primary net-run" type="submit" disabled={running !== null}>
              {running === tool ? <LoaderCircle size={14} className="spin" /> : <Search size={14} />}
              {runLabel}
            </button>
          )}
        </div>

        <div className="net-chips" role="group" aria-label="Quick targets">
          <span>Targets</span>
          {quickTargets.map((item) => {
            const Glyph = item.kind === "local" ? Monitor : item.kind === "host" ? Server : History;
            const selected = trimmedTarget === item.value.toLowerCase();
            return (
              <button key={`${item.kind}-${item.value}`} type="button" className={selected ? "active" : ""} aria-pressed={selected} title={item.value} onClick={() => setTarget(item.value)}>
                <Glyph size={12} />{item.label}
              </button>
            );
          })}
        </div>

        {tool === "scan" && (
          <div className="net-chips" role="group" aria-label="Quick port ranges">
            <span>Ports</span>
            {PORT_RANGE_PRESETS.map((preset) => {
              const selected = startPort === String(preset.start) && endPort === String(preset.end);
              return (
                <button key={preset.label} type="button" className={selected ? "active" : ""} aria-pressed={selected} onClick={() => { setStartPort(String(preset.start)); setEndPort(String(preset.end)); }}>
                  {preset.label}<small>{preset.start}–{preset.end}</small>
                </button>
              );
            })}
          </div>
        )}

      </form>

      {showScanProgress && scanLive && (() => {
        const first = Number(startPort);
        const percent = scanLive.total > 0 ? Math.min(100, Math.floor((scanLive.scanned / scanLive.total) * 100)) : 0;
        const reached = scanLive.scanned > 0 ? first + scanLive.scanned - 1 : first;
        return (
          <div className="net-progress" role="status">
            <div className="net-progress-row">
              <div className="net-progress-text"><LoaderCircle size={14} className="spin" />Scanning <strong>{target.trim()}</strong> ports {startPort}–{endPort}…</div>
              <div className="net-progress-stat" aria-label={`Scanned up to port ${reached}`}>
                <span>Port</span><strong>{reached}</strong><em>{percent}%</em>
              </div>
            </div>
            <div className="net-progress-bar determinate"><span style={{ width: `${percent}%` }} /></div>
            <div className="net-progress-foot">
              <span>{scanLive.scanned.toLocaleString()} of {scanLive.total.toLocaleString()} ports checked</span>
              {scanLive.open.length > 0 && (
                <span className="net-progress-open">Open so far: {scanLive.open.slice(0, 12).map((port) => <code key={port}>{port}</code>)}{scanLive.open.length > 12 && <em>+{scanLive.open.length - 12} more</em>}</span>
              )}
            </div>
          </div>
        );
      })()}

      {error && <p className="net-error" role="alert"><CircleAlert size={14} />{error}</p>}

      {hasResult && !showScanProgress ? (
        <section className="net-results" aria-live="polite">
          <div className="net-results-bar">
            <h2>Results</h2>
            <button type="button" className="net-copy" onClick={() => void copyReport()}>
              {copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "Copied" : "Copy"}
            </button>
          </div>
          {tool === "scan" && scan && <ScanResults data={scan} />}
          {tool === "ping" && ping && <PingResults data={ping} running={running === "ping"} />}
          {tool === "trace" && trace && <TraceResults data={trace} running={running === "trace"} />}
        </section>
      ) : (
        !showScanProgress && !error && (
          <div className="net-ready">
            <span><ActiveIcon size={22} /></span>
            <strong>Ready</strong>
            <small>Pick a target and press {runLabel}. Results appear here.</small>
          </div>
        )
      )}
    </div>
  );
}
