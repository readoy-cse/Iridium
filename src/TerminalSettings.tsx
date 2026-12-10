import { useState } from "react";
import { open as chooseFile } from "@tauri-apps/plugin-dialog";
import { Check, FolderOpen, SquareTerminal } from "lucide-react";
import type { AppearanceSettings, CursorStyle } from "./appearance";
import "./overlays.css";

export interface ShellInfo {
  name: string;
  path: string;
}

const SCROLLBACK = [1000, 5000, 10000, 50000];

export function TerminalSettings({
  appearance,
  shells,
  onChange,
}: {
  appearance: AppearanceSettings;
  shells: ShellInfo[];
  onChange: (update: Partial<AppearanceSettings>) => void;
}) {
  const detected = shells.some((shell) => shell.path === appearance.defaultShell);
  const [custom, setCustom] = useState(appearance.defaultShell !== "" && !detected);
  const isCustom = custom || (appearance.defaultShell !== "" && !detected);

  const browse = async () => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const picked = await chooseFile({ multiple: false, title: "Choose a shell executable" });
    if (typeof picked === "string") onChange({ defaultShell: picked });
  };

  const option = (key: string, active: boolean, title: string, detail: string, onClick: () => void) => (
    <button key={key} type="button" role="radio" aria-checked={active} className={`shell-option${active ? " active" : ""}`} onClick={onClick}>
      <span className="shell-option-icon"><SquareTerminal size={15} /></span>
      <span className="shell-option-copy"><strong>{title}</strong><small>{detail}</small></span>
      {active && <Check size={15} />}
    </button>
  );

  return (
    <div className="appearance-content terminal-settings">
      <section className="appearance-section">
        <div className="appearance-section-heading"><div><h4>Default shell</h4><p>Used by New terminal and the + button. Installed shells are detected automatically.</p></div></div>
        <div className="shell-list" role="radiogroup" aria-label="Default shell">
          {option("system", !isCustom && appearance.defaultShell === "", "System default", "Your usual shell", () => { setCustom(false); onChange({ defaultShell: "" }); })}
          {shells.map((shell) => option(shell.path, !isCustom && appearance.defaultShell === shell.path, shell.name, shell.path, () => { setCustom(false); onChange({ defaultShell: shell.path }); }))}
          {option("custom", isCustom, "Custom…", "Any other shell or program", () => { setCustom(true); if (!isCustom) onChange({ defaultShell: " " }); })}
        </div>
        {isCustom && (
          <div className="shell-custom">
            <label className="appearance-field">
              <span>Executable path or command</span>
              <div className="shell-custom-row">
                <input value={appearance.defaultShell.trim() === "" ? "" : appearance.defaultShell} onChange={(event) => onChange({ defaultShell: event.target.value || " " })} placeholder="C:\Program Files\Git\bin\bash.exe" spellCheck={false} />
                <button type="button" onClick={() => void browse()}><FolderOpen size={14} />Browse</button>
              </div>
            </label>
            <label className="appearance-field">
              <span>Arguments</span>
              <input value={appearance.shellArgs} onChange={(event) => onChange({ shellArgs: event.target.value })} placeholder="--login -i" spellCheck={false} />
            </label>
          </div>
        )}
      </section>

      <section className="appearance-section">
        <div className="appearance-section-heading"><div><h4>Terminal</h4><p>Cursor and history</p></div></div>
        <div className="appearance-font-grid">
          <div className="appearance-field">
            <span>Cursor style</span>
            <div className="mini-segment" role="radiogroup" aria-label="Cursor style">
              {(["block", "bar", "underline"] as CursorStyle[]).map((style) => (
                <button key={style} type="button" role="radio" aria-checked={appearance.cursorStyle === style} className={appearance.cursorStyle === style ? "active" : ""} onClick={() => onChange({ cursorStyle: style })}>{style}</button>
              ))}
            </div>
          </div>
          <label className="appearance-field">
            <span>Scrollback lines</span>
            <select value={appearance.scrollback} onChange={(event) => onChange({ scrollback: Number(event.target.value) })}>
              {SCROLLBACK.map((value) => <option key={value} value={value}>{value.toLocaleString()}</option>)}
            </select>
          </label>
        </div>
        <label className="hd-check">
          <input type="checkbox" checked={appearance.cursorBlink} onChange={(event) => onChange({ cursorBlink: event.target.checked })} />
          <span>Blinking cursor</span>
        </label>
        <p className="shell-note">Shell and cursor changes apply to terminals you open next; scrollback and cursor update open terminals at once.</p>
      </section>
    </div>
  );
}
