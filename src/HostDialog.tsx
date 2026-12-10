import { useEffect, useRef, useState, type FormEvent } from "react";
import { open as choosePrivateKey } from "@tauri-apps/plugin-dialog";
import {
  Cable,
  FileKey,
  FolderOpen,
  Folder,
  Globe,
  Hash,
  KeyRound,
  Lock,
  Server,
  ShieldAlert,
  ShieldCheck,
  Tag,
  User,
  X,
} from "lucide-react";
import "./overlays.css";

export type HostProtocol = "ssh" | "telnet";
export type HostAuthMethod = "agent" | "password" | "privateKey";

export interface HostFormValues {
  protocol: HostProtocol;
  name: string;
  address: string;
  username: string;
  port: number;
  groupId: string;
  authMethod: HostAuthMethod;
  privateKeyPath: string;
  password: string;
  savePassword: boolean;
  connect: boolean;
}

const DEFAULT_PORT: Record<HostProtocol, string> = { ssh: "22", telnet: "23" };

function isTauriApp() {
  return "__TAURI_INTERNALS__" in window;
}

export function HostDialog({
  groups,
  defaultGroup,
  initialTarget,
  onCancel,
  onSubmit,
}: {
  groups: { id: string; name: string }[];
  defaultGroup: string;
  initialTarget: string;
  onCancel: () => void;
  /** Resolves to an error message, or null when the host was saved. */
  onSubmit: (values: HostFormValues) => Promise<string | null>;
}) {
  const [protocol, setProtocol] = useState<HostProtocol>("ssh");
  const [name, setName] = useState(initialTarget);
  const [address, setAddress] = useState(initialTarget);
  const [username, setUsername] = useState("");
  const [port, setPort] = useState(DEFAULT_PORT.ssh);
  const [groupId, setGroupId] = useState(defaultGroup);
  const [authMethod, setAuthMethod] = useState<HostAuthMethod>("agent");
  const [privateKeyPath, setPrivateKeyPath] = useState("");
  const [password, setPassword] = useState("");
  const [savePassword, setSavePassword] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const addressRef = useRef<HTMLInputElement>(null);

  useEffect(() => addressRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, saving]);

  const chooseProtocol = (next: HostProtocol) => {
    setProtocol(next);
    setError("");
    setPort((current) => (current === DEFAULT_PORT[protocol] || current === "" ? DEFAULT_PORT[next] : current));
  };

  const browse = async () => {
    if (!isTauriApp()) {
      setError("Private key selection is available in the desktop app.");
      return;
    }
    try {
      const path = await choosePrivateKey({ multiple: false, title: "Select SSH private key" });
      if (typeof path === "string") {
        setPrivateKeyPath(path);
        setError("");
      }
    } catch (reason) {
      setError(`Could not select private key: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const trimmed = address.trim();
    const portNumber = Number(port || DEFAULT_PORT[protocol]);
    if (!trimmed) return setError("Enter a host name or IP address.");
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return setError("Port must be between 1 and 65535.");
    if (protocol === "ssh") {
      if (authMethod === "privateKey" && !privateKeyPath) return setError("Choose a private key file for this connection.");
      if (authMethod === "password" && savePassword && !password) return setError("Enter a password or turn off secure password saving.");
      if (authMethod === "password" && savePassword && !isTauriApp()) return setError("Secure password storage is available in the desktop app.");
    }
    setSaving(true);
    setError("");
    const failure = await onSubmit({
      protocol,
      name: name.trim() || trimmed,
      address: trimmed,
      username: protocol === "ssh" ? username.trim() : "",
      port: portNumber,
      groupId,
      authMethod: protocol === "ssh" ? authMethod : "agent",
      privateKeyPath: protocol === "ssh" && authMethod === "privateKey" ? privateKeyPath : "",
      password: protocol === "ssh" && authMethod === "password" ? password : "",
      savePassword,
      connect: submitter?.value === "connect",
    });
    setSaving(false);
    if (failure) setError(failure);
  };

  const methods: { id: HostAuthMethod; label: string; hint: string; icon: typeof KeyRound }[] = [
    { id: "agent", label: "SSH agent", hint: "Default key or agent", icon: KeyRound },
    { id: "password", label: "Password", hint: "Stored securely", icon: Lock },
    { id: "privateKey", label: "Key file", hint: "Pick a private key", icon: FileKey },
  ];

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => !saving && onCancel()}>
      <section className="modal host-dialog" role="dialog" aria-modal="true" aria-label="New connection" onMouseDown={(event) => event.stopPropagation()}>
        <header className="host-dialog-header">
          <span className="host-dialog-badge"><Server size={20} /></span>
          <div>
            <h2>New connection</h2>
            <p>Save a server once, connect in a single click.</p>
          </div>
          <button className="host-dialog-close" type="button" aria-label="Close" disabled={saving} onClick={onCancel}><X size={16} /></button>
        </header>

        <form className="host-dialog-form" onSubmit={(event) => void submit(event)}>
          <div className="host-dialog-body">
            <div className="protocol-switch" role="radiogroup" aria-label="Protocol">
              {([
                { id: "ssh", label: "SSH", hint: "Encrypted shell for servers", icon: ShieldCheck },
                { id: "telnet", label: "Telnet", hint: "Plain text, legacy devices", icon: Cable },
              ] as const).map((item) => {
                const Glyph = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={protocol === item.id}
                    className={protocol === item.id ? "active" : ""}
                    onClick={() => chooseProtocol(item.id)}
                  >
                    <span className="protocol-icon"><Glyph size={17} /></span>
                    <span className="protocol-copy"><strong>{item.label}</strong><small>{item.hint}</small></span>
                  </button>
                );
              })}
            </div>

            <div className="host-grid">
              <label className="hd-field span-2">
                <span>Host or IP address</span>
                <div className="hd-input"><Globe size={15} /><input ref={addressRef} value={address} onChange={(event) => setAddress(event.target.value)} placeholder="server.example.com" spellCheck={false} autoComplete="off" required /></div>
              </label>
              <label className="hd-field">
                <span>Port</span>
                <div className="hd-input"><Hash size={15} /><input value={port} onChange={(event) => setPort(event.target.value)} type="number" min="1" max="65535" required /></div>
              </label>
              <label className="hd-field span-2">
                <span>Display name</span>
                <div className="hd-input"><Tag size={15} /><input value={name} onChange={(event) => setName(event.target.value)} placeholder="Production server" autoComplete="off" /></div>
              </label>
              <label className="hd-field">
                <span>Group</span>
                <div className="hd-input"><Folder size={15} />
                  <select value={groupId} onChange={(event) => setGroupId(event.target.value)}>
                    {groups.map((group) => <option value={group.id} key={group.id}>{group.name}</option>)}
                  </select>
                </div>
              </label>
              {protocol === "ssh" && (
                <label className="hd-field span-3">
                  <span>Username</span>
                  <div className="hd-input"><User size={15} /><input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="root" autoComplete="off" spellCheck={false} /></div>
                </label>
              )}
            </div>

            {protocol === "ssh" ? (
              <section className="hd-section" aria-label="Authentication">
                <h3>Authentication</h3>
                <div className="auth-switch" role="radiogroup" aria-label="Authentication method">
                  {methods.map((item) => {
                    const Glyph = item.icon;
                    return (
                      <button key={item.id} type="button" role="radio" aria-checked={authMethod === item.id} className={authMethod === item.id ? "active" : ""} onClick={() => { setAuthMethod(item.id); setError(""); }}>
                        <Glyph size={15} /><span><strong>{item.label}</strong><small>{item.hint}</small></span>
                      </button>
                    );
                  })}
                </div>

                {authMethod === "privateKey" && (
                  <div className="hd-key-row">
                    <label className="hd-field">
                      <span>Private key file</span>
                      <div className="hd-input"><FileKey size={15} /><input value={privateKeyPath} readOnly placeholder="Choose a key file…" /></div>
                    </label>
                    <button type="button" className="hd-browse" onClick={() => void browse()}><FolderOpen size={14} />Browse</button>
                    <small>Key passphrases are entered in the terminal or handled by ssh-agent.</small>
                  </div>
                )}

                {authMethod === "password" && (
                  <>
                    <label className="hd-field">
                      <span>Password</span>
                      <div className="hd-input"><Lock size={15} /><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" placeholder="Enter SSH password" disabled={!savePassword} /></div>
                    </label>
                    <label className="hd-check">
                      <input type="checkbox" checked={savePassword} onChange={(event) => setSavePassword(event.target.checked)} />
                      <span>Remember in the system credential store</span>
                    </label>
                    <small className="hd-help">
                      {savePassword
                        ? "Saved only in the system credential store, never in profiles or exports."
                        : "Iridium will prompt in the terminal each time; the password will not be saved."}
                    </small>
                  </>
                )}
              </section>
            ) : (
              <p className="hd-warning"><ShieldAlert size={16} /><span>Telnet sends everything, including passwords, as plain text. Use it only on trusted networks. You sign in inside the terminal.</span></p>
            )}

            {error && <p className="hd-error" role="alert">{error}</p>}
          </div>

          <footer className="host-dialog-footer">
            <button type="button" className="hd-ghost" disabled={saving} onClick={onCancel}>Cancel</button>
            <span />
            <button type="submit" value="save" className="hd-secondary" disabled={saving}>Save host</button>
            <button type="submit" value="connect" className="hd-primary" disabled={saving}>{saving ? "Saving…" : "Save & Connect"}</button>
          </footer>
        </form>
      </section>
    </div>
  );
}
