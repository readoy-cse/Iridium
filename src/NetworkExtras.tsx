import { invoke } from "@tauri-apps/api/core";
import { Check, CircleAlert, Copy, History, LoaderCircle, Search } from "lucide-react";
import { type FormEvent, type ReactNode, useMemo, useState } from "react";

import { Banner, fmtMs, NET_TOOLS, type NetTool, Stats, ToolHeader, useRequest } from "./netShared";

/* ------------------------------------------------------------------ shared UI */

function RunButton({ busy, label }: { busy: boolean; label: string }) {
  return (
    <button className="primary net-run" type="submit" disabled={busy}>
      {busy ? <LoaderCircle size={14} className="spin" /> : <Search size={14} />}
      {label}
    </button>
  );
}

function ErrorLine({ message }: { message: string }) {
  return message ? <p className="net-error" role="alert"><CircleAlert size={14} />{message}</p> : null;
}

function ReadyCard({ tool, hint }: { tool: NetTool; hint: string }) {
  const info = NET_TOOLS.find((item) => item.id === tool);
  const Glyph = info?.icon ?? Search;
  return (
    <div className="net-ready">
      <span><Glyph size={22} /></span>
      <strong>Ready</strong>
      <small>{hint}</small>
    </div>
  );
}

function ResultsBar({ text, children }: { text: string; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard may be blocked; nothing else to do */
    }
  };
  return (
    <div className="net-results-bar">
      <h2>Results</h2>
      {children}
      <button type="button" className="net-copy" onClick={() => void copy()}>
        {copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Chips({ label, items, selected, onPick }: { label: string; items: { value: string; label: string }[]; selected: (value: string) => boolean; onPick: (value: string) => void }) {
  return (
    <div className="net-chips" role="group" aria-label={label}>
      <span>{label}</span>
      {items.map((item) => (
        <button key={item.value} type="button" className={selected(item.value) ? "active" : ""} aria-pressed={selected(item.value)} onClick={() => onPick(item.value)}>
          {item.label}
        </button>
      ))}
    </div>
  );
}

function useRecent(key: string, max = 6) {
  const [items, setItems] = useState<string[]>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, max) : [];
    } catch {
      return [];
    }
  });
  const add = (value: string) => {
    setItems((current) => {
      const next = [value, ...current.filter((item) => item.toLowerCase() !== value.toLowerCase())].slice(0, max);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* recents are optional */
      }
      return next;
    });
  };
  return { items, add };
}

function RecentChips({ items, current, onPick }: { items: string[]; current: string; onPick: (value: string) => void }) {
  if (items.length === 0) return null;
  return (
    <div className="net-chips" role="group" aria-label="Recent">
      <span>Recent</span>
      {items.map((item) => (
        <button key={item} type="button" className={current.trim().toLowerCase() === item.toLowerCase() ? "active" : ""} title={item} onClick={() => onPick(item)}>
          <History size={12} />{item}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ DNS */

type DnsRecord = { name: string; recordType: string; ttl: number; data: string };
type DnsResult = { query: string; resolver: string; records: DnsRecord[]; errors: string[]; durationMs: number };

const DNS_TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "SRV", "CAA"];
const DNS_RESOLVERS = [
  { value: "1.1.1.1", label: "Cloudflare 1.1.1.1" },
  { value: "8.8.8.8", label: "Google 8.8.8.8" },
  { value: "9.9.9.9", label: "Quad9 9.9.9.9" },
  { value: "custom", label: "Custom…" },
];
const IP_LIKE = /^[\d.]+$|:/;

function fmtTtl(seconds: number) {
  if (seconds >= 86400 && seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function DnsTool() {
  const [query, setQuery] = useState("");
  const [types, setTypes] = useState<string[]>([]);
  const [resolver, setResolver] = useState("1.1.1.1");
  const [custom, setCustom] = useState("");
  const recent = useRecent("iridium.dnsQueries");
  const { busy, error, result, run } = useRequest<DnsResult>();
  const isIp = IP_LIKE.test(query.trim());

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = query.trim();
    if (!name) return;
    const server = resolver === "custom" ? custom.trim() : resolver;
    void run(async () => {
      const data = await invoke<DnsResult>("dns_lookup", { query: name, types: isIp ? [] : types.length ? types : ["ALL"], resolver: server });
      recent.add(name);
      return data;
    });
  };

  const toggle = (type: string) => setTypes((current) => (current.includes(type) ? current.filter((item) => item !== type) : [...current, type]));
  const records = useMemo(() => result?.records ?? [], [result]);
  const text = result
    ? [`DNS ${result.query} @${result.resolver}`, ...records.map((record) => [record.name, record.recordType, record.ttl, record.data].join("\t"))].join("\n")
    : "";

  return (
    <>
      <form className="net-panel" onSubmit={submit}>
        <div className="net-fields">
          <label className="net-target">Domain or IP address
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="example.com, or an IP for reverse lookup" spellCheck={false} required />
          </label>
          <RunButton busy={busy} label="Lookup" />
        </div>
        <div className="net-chips" role="group" aria-label="Record types">
          <span>Records</span>
          <button type="button" className={types.length === 0 ? "active" : ""} aria-pressed={types.length === 0} disabled={isIp} onClick={() => setTypes([])}>All common</button>
          {DNS_TYPES.map((type) => (
            <button key={type} type="button" className={types.includes(type) ? "active" : ""} aria-pressed={types.includes(type)} disabled={isIp} onClick={() => toggle(type)}>{type}</button>
          ))}
        </div>
        <div className="net-chips" role="group" aria-label="Resolver">
          <span>Resolver</span>
          {DNS_RESOLVERS.map((item) => (
            <button key={item.value} type="button" className={resolver === item.value ? "active" : ""} aria-pressed={resolver === item.value} onClick={() => setResolver(item.value)}>{item.label}</button>
          ))}
          {resolver === "custom" && (
            <input className="net-inline-input" value={custom} onChange={(event) => setCustom(event.target.value)} placeholder="IP, e.g. 192.168.1.1" aria-label="Custom resolver IP address" spellCheck={false} required />
          )}
        </div>
        <RecentChips items={recent.items} current={query} onPick={setQuery} />
      </form>

      <ErrorLine message={error} />
      {result ? (
        <section className="net-results" aria-live="polite">
          <ResultsBar text={text} />
          <Stats items={[
            { label: "Query", value: result.query },
            { label: "Resolver", value: result.resolver },
            { label: "Records", value: String(records.length), tone: "accent" },
            { label: "Time", value: `${result.durationMs} ms` },
          ]} />
          {result.errors.map((message) => <Banner key={message} tone="warn">{message}</Banner>)}
          {records.length === 0 && result.errors.length === 0 && <Banner tone="info">No records of the chosen types exist for this name.</Banner>}
          {records.length > 0 && (
            <div className="net-table dns" role="table" aria-label="DNS records">
              <div className="net-row head" role="row">
                <span role="columnheader">Name</span><span role="columnheader">Type</span><span role="columnheader">TTL</span><span role="columnheader">Value</span>
              </div>
              {records.map((record, index) => (
                <div className="net-row" role="row" key={`${record.recordType}-${index}`}>
                  <span role="cell" className="net-soft net-wrap">{record.name}</span>
                  <span role="cell"><code className="net-badge small">{record.recordType}</code></span>
                  <span role="cell" className="net-soft" title={`${record.ttl} seconds`}>{fmtTtl(record.ttl)}</span>
                  <span role="cell" className="net-address net-wrap">{record.data}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : !error && <ReadyCard tool="dns" hint="Enter a domain and press Lookup. Enter an IP address for a reverse (PTR) lookup." />}
    </>
  );
}

/* ------------------------------------------------------------------ WHOIS */

type WhoisResult = { query: string; server: string; chain: string[]; text: string; durationMs: number };

function WhoisTool() {
  const [query, setQuery] = useState("");
  const recent = useRecent("iridium.whoisQueries");
  const { busy, error, result, run } = useRequest<WhoisResult>();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = query.trim();
    if (!name) return;
    void run(async () => {
      const data = await invoke<WhoisResult>("whois_lookup", { query: name });
      recent.add(name);
      return data;
    });
  };

  return (
    <>
      <form className="net-panel" onSubmit={submit}>
        <div className="net-fields">
          <label className="net-target">Domain or IP address
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="example.com or 8.8.8.8" spellCheck={false} required />
          </label>
          <RunButton busy={busy} label="Look up" />
        </div>
        <RecentChips items={recent.items} current={query} onPick={setQuery} />
      </form>

      <ErrorLine message={error} />
      {result ? (
        <section className="net-results" aria-live="polite">
          <ResultsBar text={result.text} />
          <Stats items={[
            { label: "Query", value: result.query },
            { label: "Answered by", value: result.server },
            { label: "Servers asked", value: String(result.chain.length), title: result.chain.join(" → ") },
            { label: "Time", value: `${(result.durationMs / 1000).toFixed(1)} s` },
          ]} />
          <pre className="net-pre">{result.text.trim() || "The server returned no text."}</pre>
        </section>
      ) : !error && <ReadyCard tool="whois" hint="Enter a domain or IP address and press Look up. The registry is found automatically." />}
    </>
  );
}

/* ------------------------------------------------------------------ HTTP */

type HttpHeader = { name: string; value: string };
type HttpResult = {
  url: string;
  finalUrl: string;
  status: number;
  reason: string;
  httpVersion: string;
  remoteIp: string;
  tls: string | null;
  totalMs: number;
  timings: { dnsMs: number; connectMs: number; tlsMs: number | null; waitMs: number; downloadMs: number };
  sizeBytes: number;
  sizeTruncated: boolean;
  headers: HttpHeader[];
  redirects: { url: string; status: number; location: string | null; ms: number }[];
};

function fmtBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function statusTone(status: number) {
  return status < 300 ? "good" : status < 400 ? "mid" : "bad";
}

function HttpTool() {
  const [url, setUrl] = useState("");
  const [method, setMethod] = useState("GET");
  const [follow, setFollow] = useState(true);
  const [insecure, setInsecure] = useState(false);
  const recent = useRecent("iridium.httpUrls");
  const { busy, error, result, run } = useRequest<HttpResult>();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = url.trim();
    if (!value) return;
    void run(async () => {
      const data = await invoke<HttpResult>("http_check", { url: value, method, followRedirects: follow, insecure });
      recent.add(value);
      return data;
    });
  };

  const phases = result
    ? [
        { key: "dns", label: "DNS", ms: result.timings.dnsMs },
        { key: "connect", label: "Connect", ms: result.timings.connectMs },
        ...(result.timings.tlsMs === null ? [] : [{ key: "tls", label: "TLS", ms: result.timings.tlsMs }]),
        { key: "wait", label: "Wait", ms: result.timings.waitMs },
        { key: "download", label: "Download", ms: result.timings.downloadMs },
      ]
    : [];
  const phaseTotal = phases.reduce((sum, phase) => sum + phase.ms, 0) || 1;
  const text = result
    ? [
        `${method} ${result.url} -> ${result.status} ${result.reason} (${result.finalUrl})`,
        ...phases.map((phase) => `${phase.label}\t${fmtMs(phase.ms)}`),
        ...result.headers.map((header) => `${header.name}: ${header.value}`),
      ].join("\n")
    : "";

  return (
    <>
      <form className="net-panel" onSubmit={submit}>
        <div className="net-fields">
          <label className="net-target">URL
            <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/health" spellCheck={false} required />
          </label>
          <RunButton busy={busy} label="Check" />
        </div>
        <div className="net-chips" role="group" aria-label="Request options">
          <span>Method</span>
          {["GET", "HEAD"].map((item) => (
            <button key={item} type="button" className={method === item ? "active" : ""} aria-pressed={method === item} onClick={() => setMethod(item)}>{item}</button>
          ))}
          <label className="net-check"><input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />Follow redirects</label>
          <label className="net-check"><input type="checkbox" checked={insecure} onChange={(event) => setInsecure(event.target.checked)} />Ignore TLS errors</label>
        </div>
        <RecentChips items={recent.items} current={url} onPick={setUrl} />
      </form>

      <ErrorLine message={error} />
      {result ? (
        <section className="net-results" aria-live="polite">
          <ResultsBar text={text} />
          <Stats items={[
            { label: "Status", value: `${result.status} ${result.reason}`.trim(), tone: statusTone(result.status) },
            { label: "Total time", value: fmtMs(result.totalMs) },
            { label: "Server IP", value: result.remoteIp },
            { label: "Size", value: method === "HEAD" ? "—" : `${result.sizeTruncated ? "≥ " : ""}${fmtBytes(result.sizeBytes)}` },
            { label: "Protocol", value: result.tls ? result.tls.split(",")[0] : result.httpVersion, title: result.tls ?? result.httpVersion },
          ]} />
          {insecure && result.tls && <Banner tone="warn">TLS certificate errors were ignored for this request.</Banner>}

          {result.redirects.length > 0 && (
            <div className="net-block">
              <h3>Redirects <small>{result.redirects.length}</small></h3>
              <ol className="net-chain">
                {result.redirects.map((hop, index) => (
                  <li key={index}><code className="net-badge small">{hop.status}</code><span className="net-wrap">{hop.url}</span><small>{fmtMs(hop.ms)}</small></li>
                ))}
                <li className="final"><code className={`net-badge small ${statusTone(result.status)}`}>{result.status}</code><span className="net-wrap">{result.finalUrl}</span></li>
              </ol>
            </div>
          )}

          <div className="net-block">
            <h3>Timing <small>final request</small></h3>
            <div className="net-timing" role="img" aria-label="Time spent in each phase">
              {phases.map((phase) => (
                <i key={phase.key} className={phase.key} style={{ flexGrow: Math.max(phase.ms, phaseTotal * 0.01) }} title={`${phase.label}: ${fmtMs(phase.ms)}`} />
              ))}
            </div>
            <ul className="net-legend">
              {phases.map((phase) => (
                <li key={phase.key}><i className={phase.key} />{phase.label}<strong>{fmtMs(phase.ms)}</strong></li>
              ))}
            </ul>
          </div>

          <div className="net-table hdr" role="table" aria-label="Response headers">
            <div className="net-row head" role="row"><span role="columnheader">Header</span><span role="columnheader">Value</span></div>
            {result.headers.map((header, index) => (
              <div className="net-row" role="row" key={`${header.name}-${index}`}>
                <span role="cell" className="net-strong net-wrap">{header.name}</span>
                <span role="cell" className="net-soft net-wrap">{header.value}</span>
              </div>
            ))}
          </div>
        </section>
      ) : !error && <ReadyCard tool="http" hint="Enter a URL and press Check. A missing scheme means https." />}
    </>
  );
}

/* ------------------------------------------------------------------ TLS */

type CertInfo = {
  subject: string;
  commonName: string | null;
  issuer: string;
  notBefore: string;
  notAfter: string;
  daysLeft: number;
  sans: string[];
  serial: string;
  signatureAlgorithm: string;
  publicKey: string;
  fingerprintSha256: string;
  isCa: boolean;
  selfSigned: boolean;
};
type TlsResult = {
  host: string;
  port: number;
  address: string;
  protocol: string;
  cipher: string;
  trusted: boolean;
  trustError: string | null;
  hostnameMatches: boolean;
  certificates: CertInfo[];
  durationMs: number;
};

function expiryTone(days: number) {
  return days < 0 ? "bad" : days < 30 ? "mid" : "good";
}

function expiryText(days: number) {
  if (days < 0) return `Expired ${-days} ${-days === 1 ? "day" : "days"} ago`;
  if (days === 0) return "Expires today";
  return `${days} ${days === 1 ? "day" : "days"} left`;
}

function CertCard({ cert, index }: { cert: CertInfo; index: number }) {
  const role = index === 0 ? "Server certificate" : cert.selfSigned ? "Root certificate" : "Intermediate CA";
  return (
    <article className="net-cert">
      <header>
        <strong>{role}</strong>
        <span className={`net-expiry ${expiryTone(cert.daysLeft)}`}>{expiryText(cert.daysLeft)}</span>
      </header>
      <dl className="net-kv">
        <dt>Subject</dt><dd>{cert.subject}</dd>
        <dt>Issuer</dt><dd>{cert.issuer}</dd>
        <dt>Valid</dt><dd>{cert.notBefore} → {cert.notAfter}</dd>
        {cert.sans.length > 0 && (<><dt>Names</dt><dd>{cert.sans.slice(0, 12).join(", ")}{cert.sans.length > 12 ? ` +${cert.sans.length - 12} more` : ""}</dd></>)}
        <dt>Key</dt><dd>{cert.publicKey}</dd>
        <dt>Signature</dt><dd>{cert.signatureAlgorithm}</dd>
        <dt>Serial</dt><dd className="net-address">{cert.serial}</dd>
        <dt>SHA-256</dt><dd className="net-address">{cert.fingerprintSha256}</dd>
      </dl>
    </article>
  );
}

function TlsTool() {
  const [host, setHost] = useState("");
  const [port, setPort] = useState("443");
  const recent = useRecent("iridium.tlsHosts");
  const { busy, error, result, run } = useRequest<TlsResult>();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = host.trim();
    const number = Number(port);
    if (!name) return;
    void run(async () => {
      if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error("Enter a port between 1 and 65535.");
      const data = await invoke<TlsResult>("tls_check", { host: name, port: number });
      recent.add(name);
      return data;
    });
  };

  const leaf = result?.certificates[0];
  const text = result
    ? [
        `TLS ${result.host}:${result.port} (${result.address}) ${result.protocol} ${result.cipher}`,
        result.trusted ? "Trusted" : `Not trusted: ${result.trustError ?? ""}`,
        ...result.certificates.map((cert) => `${cert.subject} | issuer ${cert.issuer} | ${cert.notBefore} -> ${cert.notAfter} (${cert.daysLeft} days) | SHA-256 ${cert.fingerprintSha256}`),
      ].join("\n")
    : "";

  return (
    <>
      <form className="net-panel" onSubmit={submit}>
        <div className="net-fields tls">
          <label className="net-target">Host name
            <input value={host} onChange={(event) => setHost(event.target.value)} placeholder="example.com" spellCheck={false} required />
          </label>
          <label>Port
            <input type="number" min="1" max="65535" value={port} onChange={(event) => setPort(event.target.value)} required />
          </label>
          <RunButton busy={busy} label="Check" />
        </div>
        <Chips label="Ports" items={[{ value: "443", label: "443 HTTPS" }, { value: "465", label: "465 SMTPS" }, { value: "993", label: "993 IMAPS" }, { value: "8443", label: "8443" }]} selected={(value) => port === value} onPick={setPort} />
        <RecentChips items={recent.items} current={host} onPick={setHost} />
      </form>

      <ErrorLine message={error} />
      {result && leaf ? (
        <section className="net-results" aria-live="polite">
          <ResultsBar text={text} />
          {!result.trusted
            ? <Banner tone="warn">Not trusted: {result.trustError}. The certificate details below were still read from the server.</Banner>
            : leaf.daysLeft < 0 ? <Banner tone="warn">The certificate has expired.</Banner>
            : !result.hostnameMatches ? <Banner tone="warn">The certificate does not list {result.host}.</Banner>
            : leaf.daysLeft < 30 ? <Banner tone="warn">Trusted, but it expires in {leaf.daysLeft} {leaf.daysLeft === 1 ? "day" : "days"}.</Banner>
            : <Banner tone="ok">Trusted and valid for {result.host}. {expiryText(leaf.daysLeft)}.</Banner>}
          <Stats items={[
            { label: "Host", value: `${result.host}:${result.port}` },
            { label: "Address", value: result.address },
            { label: "Protocol", value: result.protocol },
            { label: "Cipher", value: result.cipher.replace(/^TLS13_|^TLS_/, "") },
            { label: "Expires", value: expiryText(leaf.daysLeft), tone: expiryTone(leaf.daysLeft) },
          ]} />
          <div className="net-block">
            <h3>Certificate chain <small>{result.certificates.length}</small></h3>
            <div className="net-certs">
              {result.certificates.map((cert, index) => <CertCard cert={cert} index={index} key={cert.fingerprintSha256} />)}
            </div>
          </div>
        </section>
      ) : !error && <ReadyCard tool="tls" hint="Enter a host name and press Check to read its certificate and expiry date." />}
    </>
  );
}

/* ------------------------------------------------------------------ Subnet */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function parseIp(text: string): number | null {
  const match = IPV4.exec(text.trim());
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function ipText(value: number) {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

function maskFor(prefix: number) {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

function binary(value: number) {
  return value.toString(2).padStart(32, "0").replace(/(.{8})(?=.)/g, "$1.");
}

function addressKind(ip: number) {
  const [a, b] = [ip >>> 24, (ip >>> 16) & 255];
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "Private (RFC 1918)";
  if (a === 127) return "Loopback";
  if (a === 169 && b === 254) return "Link-local";
  if (a === 100 && b >= 64 && b <= 127) return "Carrier-grade NAT";
  if (a >= 224 && a <= 239) return "Multicast";
  if (a >= 240) return "Reserved";
  if (a === 0) return "This network";
  return "Public";
}

type Subnet = { ip: number; prefix: number; mask: number; network: number; broadcast: number; first: number; last: number; hosts: number };

function computeSubnet(ip: number, prefix: number): Subnet {
  const mask = maskFor(prefix);
  const network = (ip & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  const size = 2 ** (32 - prefix);
  if (prefix >= 31) return { ip, prefix, mask, network, broadcast, first: network, last: broadcast, hosts: size };
  return { ip, prefix, mask, network, broadcast, first: network + 1, last: broadcast - 1, hosts: size - 2 };
}

/** Accepts "10.0.0.5/24", "10.0.0.5 255.255.255.0" or a bare address (treated as /32). */
function parseCidr(text: string): { subnet: Subnet } | { error: string } {
  const value = text.trim();
  if (!value) return { error: "" };
  const [addressPart, rest] = value.split(/[\s/]+/, 2);
  const ip = parseIp(addressPart);
  if (ip === null) return { error: "Enter an IPv4 address such as 192.168.1.10/24." };
  if (rest === undefined) return { subnet: computeSubnet(ip, 32) };
  if (rest.includes(".")) {
    const mask = parseIp(rest);
    if (mask === null) return { error: "The netmask is not a valid IPv4 mask." };
    const ones = mask.toString(2).replace(/0/g, "").length;
    if (maskFor(ones) !== mask) return { error: "The netmask must be contiguous, like 255.255.255.0." };
    return { subnet: computeSubnet(ip, ones) };
  }
  const prefix = Number(rest);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return { error: "The prefix length must be between 0 and 32." };
  return { subnet: computeSubnet(ip, prefix) };
}

function SubnetTool() {
  const [input, setInput] = useState("192.168.1.10/24");
  const [splitTo, setSplitTo] = useState("");
  const parsed = useMemo(() => parseCidr(input), [input]);
  const subnet = "subnet" in parsed ? parsed.subnet : null;

  const splitPrefix = Number(splitTo);
  const splitValid = subnet !== null && Number.isInteger(splitPrefix) && splitPrefix > subnet.prefix && splitPrefix <= 32;
  const splitCount = splitValid ? 2 ** (splitPrefix - subnet.prefix) : 0;
  const splits = useMemo(() => {
    if (!splitValid || !subnet) return [];
    const step = 2 ** (32 - splitPrefix);
    return Array.from({ length: Math.min(splitCount, 64) }, (_, index) => computeSubnet((subnet.network + index * step) >>> 0, splitPrefix));
  }, [splitValid, subnet, splitPrefix, splitCount]);

  const rows: [string, string][] = subnet
    ? [
        ["Address", ipText(subnet.ip)],
        ["Network", `${ipText(subnet.network)}/${subnet.prefix}`],
        ["Netmask", ipText(subnet.mask)],
        ["Wildcard", ipText(~subnet.mask >>> 0)],
        ["Broadcast", subnet.prefix >= 31 ? "—" : ipText(subnet.broadcast)],
        ["First host", ipText(subnet.first)],
        ["Last host", ipText(subnet.last)],
        ["Usable hosts", subnet.hosts.toLocaleString()],
        ["Type", addressKind(subnet.ip)],
      ]
    : [];
  const text = rows.map(([label, value]) => `${label}\t${value}`).join("\n");

  return (
    <>
      <form className="net-panel" onSubmit={(event) => event.preventDefault()}>
        <div className="net-fields single">
          <label className="net-target">IPv4 address with prefix or netmask
            <input value={input} onChange={(event) => setInput(event.target.value)} placeholder="192.168.1.10/24 or 10.0.0.1 255.255.0.0" spellCheck={false} autoFocus />
          </label>
        </div>
        <Chips label="Common" items={["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "192.168.1.0/24", "10.0.1.0/28"].map((value) => ({ value, label: value }))} selected={(value) => input.trim() === value} onPick={setInput} />
      </form>

      {"error" in parsed && parsed.error && <ErrorLine message={parsed.error} />}
      {subnet ? (
        <section className="net-results">
          <ResultsBar text={text} />
          <Stats items={[
            { label: "Network", value: `${ipText(subnet.network)}/${subnet.prefix}`, tone: "accent" },
            { label: "Usable hosts", value: subnet.hosts.toLocaleString() },
            { label: "Range", value: `${ipText(subnet.first)} – ${ipText(subnet.last)}` },
            { label: "Netmask", value: ipText(subnet.mask) },
          ]} />
          <div className="net-table kv2" role="table" aria-label="Subnet details">
            {rows.map(([label, value]) => (
              <div className="net-row" role="row" key={label}>
                <span role="cell" className="net-soft">{label}</span>
                <span role="cell" className="net-address">{value}</span>
              </div>
            ))}
            <div className="net-row" role="row"><span role="cell" className="net-soft">Netmask (binary)</span><span role="cell" className="net-address">{binary(subnet.mask)}</span></div>
            <div className="net-row" role="row"><span role="cell" className="net-soft">Address (binary)</span><span role="cell" className="net-address">{binary(subnet.ip)}</span></div>
          </div>

          <div className="net-block">
            <h3>Split into smaller subnets</h3>
            <div className="net-chips" role="group" aria-label="Split prefix">
              <span>New prefix</span>
              <input className="net-inline-input narrow" type="number" min={subnet.prefix + 1} max="32" value={splitTo} onChange={(event) => setSplitTo(event.target.value)} placeholder={`/${Math.min(32, subnet.prefix + 2)}`} aria-label="New prefix length" />
              {splitValid && <small className="net-soft">{splitCount.toLocaleString()} subnets of {(2 ** (32 - splitPrefix)).toLocaleString()} addresses{splitCount > 64 ? " (first 64 shown)" : ""}</small>}
            </div>
            {splits.length > 0 && (
              <div className="net-table split" role="table" aria-label="Subnets">
                <div className="net-row head" role="row"><span role="columnheader">Subnet</span><span role="columnheader">Host range</span><span role="columnheader">Broadcast</span></div>
                {splits.map((item) => (
                  <div className="net-row" role="row" key={item.network}>
                    <span role="cell" className="net-address">{ipText(item.network)}/{item.prefix}</span>
                    <span role="cell" className="net-soft">{ipText(item.first)} – {ipText(item.last)}</span>
                    <span role="cell" className="net-soft">{item.prefix >= 31 ? "—" : ipText(item.broadcast)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      ) : !("error" in parsed && parsed.error) && <ReadyCard tool="subnet" hint="Type an address with a prefix, such as 192.168.1.10/24." />}
    </>
  );
}

/* ------------------------------------------------------------------ Wake-on-LAN */

function WolTool() {
  const [mac, setMac] = useState("");
  const [broadcast, setBroadcast] = useState("255.255.255.255");
  const [port, setPort] = useState("9");
  const recent = useRecent("iridium.wolMacs");
  const { busy, error, result, run } = useRequest<string>();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const address = mac.trim();
    void run(async () => {
      const message = await invoke<string>("wake_on_lan", { mac: address, broadcast: broadcast.trim(), port: Number(port) });
      recent.add(address);
      return message;
    });
  };

  return (
    <>
      <form className="net-panel" onSubmit={submit}>
        <div className="net-fields wol">
          <label className="net-target">MAC address
            <input value={mac} onChange={(event) => setMac(event.target.value)} placeholder="AA:BB:CC:DD:EE:FF" spellCheck={false} required />
          </label>
          <label>Broadcast address
            <input value={broadcast} onChange={(event) => setBroadcast(event.target.value)} spellCheck={false} required />
          </label>
          <label>Port
            <input type="number" min="1" max="65535" value={port} onChange={(event) => setPort(event.target.value)} required />
          </label>
          <RunButton busy={busy} label="Wake" />
        </div>
        <Chips label="Ports" items={[{ value: "9", label: "9 (default)" }, { value: "7", label: "7" }]} selected={(value) => port === value} onPick={setPort} />
        <RecentChips items={recent.items} current={mac} onPick={setMac} />
      </form>

      <ErrorLine message={error} />
      {result ? (
        <section className="net-results" aria-live="polite">
          <Banner tone="ok">{result}</Banner>
          <p className="net-footnote">A magic packet only reaches machines on the same network, and only if Wake-on-LAN is enabled in the device&rsquo;s BIOS/firmware and network adapter settings. There is no reply, so check the machine to confirm it woke up.</p>
        </section>
      ) : !error && <ReadyCard tool="wol" hint="Enter the target's MAC address and press Wake to broadcast a magic packet." />}
    </>
  );
}

/* ------------------------------------------------------------------ entry */

/** Renders every extra tool but shows only the active one, so results survive switching tools. */
export default function NetworkExtras({ tool }: { tool: NetTool }) {
  const panes: [NetTool, ReactNode][] = [
    ["dns", <DnsTool key="dns" />],
    ["whois", <WhoisTool key="whois" />],
    ["http", <HttpTool key="http" />],
    ["tls", <TlsTool key="tls" />],
    ["subnet", <SubnetTool key="subnet" />],
    ["wol", <WolTool key="wol" />],
  ];
  return (
    <div className="feature-page net-page">
      <ToolHeader tool={tool} />
      {panes.map(([id, node]) => (
        <div className="net-pane" key={id} hidden={id !== tool}>{node}</div>
      ))}
    </div>
  );
}
