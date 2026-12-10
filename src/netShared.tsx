import {
  Activity, Calculator, CircleAlert, Gauge, Globe, Info, LockKeyhole, Power, Route, ScanLine, ScrollText, ShieldCheck, type LucideIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type NetTool = "scan" | "ping" | "trace" | "dns" | "whois" | "http" | "tls" | "subnet" | "wol";
export type NetGroup = "Connectivity" | "Lookup" | "Web" | "Utilities";

export type NetToolInfo = { id: NetTool; label: string; short: string; icon: LucideIcon; blurb: string; group: NetGroup };

export const NET_TOOLS: NetToolInfo[] = [
  { id: "scan", group: "Connectivity", label: "Port scan", short: "Find open TCP ports", icon: ScanLine, blurb: "Find open TCP ports on a host and see what each one is used for." },
  { id: "ping", group: "Connectivity", label: "Ping", short: "Latency and packet loss", icon: Activity, blurb: "Measure how fast a host answers and whether packets are lost." },
  { id: "trace", group: "Connectivity", label: "Traceroute", short: "Path to a host", icon: Route, blurb: "Follow the path your traffic takes, router by router, to a host." },
  { id: "dns", group: "Lookup", label: "DNS lookup", short: "A, MX, TXT, NS and more", icon: Globe, blurb: "Query DNS records through a resolver of your choice, like dig." },
  { id: "whois", group: "Lookup", label: "WHOIS", short: "Domain and IP ownership", icon: ScrollText, blurb: "See who registered a domain or owns an IP address, and when it expires." },
  { id: "http", group: "Web", label: "HTTP check", short: "Status, headers, timings", icon: Gauge, blurb: "Request a URL and see the status, redirects, headers and where the time went." },
  { id: "tls", group: "Web", label: "TLS certificate", short: "Expiry and chain", icon: LockKeyhole, blurb: "Inspect a server's certificate chain and check when it expires." },
  { id: "subnet", group: "Utilities", label: "Subnet calculator", short: "CIDR and IP ranges", icon: Calculator, blurb: "Work out the network, broadcast and host range of an IPv4 CIDR block." },
  { id: "wol", group: "Utilities", label: "Wake-on-LAN", short: "Power on a machine", icon: Power, blurb: "Send a magic packet to switch on a computer that is asleep or off." },
];

export const NET_GROUPS: NetGroup[] = ["Connectivity", "Lookup", "Web", "Utilities"];

/** Tools handled by NetworkExtras (everything except scan/ping/trace). */
export function isExtraTool(tool: NetTool) {
  return tool !== "scan" && tool !== "ping" && tool !== "trace";
}

export function isTauriApp() {
  return "__TAURI_INTERNALS__" in window;
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Formats a round-trip time; 0.5 is how the backend reports "under 1 ms". */
export function fmtMs(ms: number | null | undefined) {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1) return "<1 ms";
  return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

export function latencyClass(ms: number) {
  return ms < 60 ? "good" : ms < 150 ? "mid" : "bad";
}

export function Stats({ items }: { items: { label: string; value: string; tone?: string; title?: string }[] }) {
  return (
    <div className="net-stats">
      <div className="net-stats-grid">
        {items.map((item) => (
          <div key={item.label}>
            <span>{item.label}</span>
            <strong className={item.tone} title={item.title ?? item.value}>{item.value}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A labelled row of quick-pick chips. It stays on one line; chips that do not fit are
 * hidden until the "+N more" button is pressed.
 */
export function ChipRow({ label, children }: { label: string; children: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(0);

  const measure = useCallback(() => {
    const element = track.current;
    if (!element || expanded) return;
    const edge = element.getBoundingClientRect().right;
    let count = 0;
    for (const child of Array.from(element.children)) {
      if (child.getBoundingClientRect().right > edge + 1) count += 1;
    }
    setHidden(count);
  }, [expanded]);

  useLayoutEffect(measure);
  useEffect(() => {
    const element = track.current;
    if (!element) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  const showToggle = expanded || hidden > 0;
  return (
    <div className={`net-chips${expanded ? " expanded" : ""}`} role="group" aria-label={label}>
      <span className="net-chips-label">{label}</span>
      <div className="net-chips-track" ref={track}>{children}</div>
      {showToggle && (
        <button type="button" className="net-chips-toggle" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Less" : `+${hidden} more`}
        </button>
      )}
    </div>
  );
}

export function Banner({ tone, children }: { tone: "ok" | "warn" | "info"; children: ReactNode }) {
  const Glyph = tone === "ok" ? ShieldCheck : tone === "warn" ? CircleAlert : Info;
  return <p className={`net-banner ${tone}`}><Glyph size={14} />{children}</p>;
}

export function ToolHeader({ tool, busy }: { tool: NetTool; busy?: ReactNode }) {
  const info = NET_TOOLS.find((item) => item.id === tool) ?? NET_TOOLS[0];
  const Glyph = info.icon;
  return (
    <header className="net-header">
      <span className="net-header-icon"><Glyph size={22} /></span>
      <div className="net-header-text">
        <span className="net-eyebrow">Network Tools</span>
        <h1>{info.label}</h1>
        <p>{info.blurb}</p>
      </div>
      {busy}
    </header>
  );
}

/** Runs one request at a time and keeps its result and error. */
export function useRequest<T>() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<T | null>(null);
  const busyRef = useRef(false);

  const run = useCallback(async (task: () => Promise<T>) => {
    if (busyRef.current) return;
    if (!isTauriApp()) {
      setError("Network tools are available in the desktop app only.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      setResult(await task());
    } catch (failure) {
      setResult(null);
      setError(errorText(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  return { busy, error, result, run, setError };
}
