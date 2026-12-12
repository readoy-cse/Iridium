import Editor, { loader, type OnMount } from "@monaco-editor/react";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save as chooseSavePath } from "@tauri-apps/plugin-dialog";
import type { EditorTab, EditorOrigin } from "./workspaceTypes";
import {
  THEME_PRESETS,
  resolveCodeFont,
  type AppearanceSettings,
} from "./appearance";

const TEXT_FILE_EXTENSIONS = [
  "txt", "md", "json", "yaml", "yml", "toml", "conf", "cfg", "ini", "log",
  "sh", "ps1", "py", "js", "jsx", "ts", "tsx", "rs", "html", "css", "xml",
  "sql", "env",
];

loader.config({ paths: { vs: `${import.meta.env.BASE_URL}monaco/vs` } });

function isTauriApp() {
  return "__TAURI_INTERNALS__" in window;
}

function fileName(path: string) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function languageFromPath(path: string | undefined) {
  const parts = path?.split(".");
  const extension = parts?.[parts.length - 1]?.toLowerCase();
  const languages: Record<string, string> = {
    cfg: "ini",
    conf: "ini",
    css: "css",
    html: "html",
    ini: "ini",
    js: "javascript",
    json: "json",
    log: "plaintext",
    md: "markdown",
    py: "python",
    ps1: "powershell",
    rs: "rust",
    sh: "shell",
    sql: "sql",
    toml: "ini",
    ts: "typescript",
    tsx: "typescript",
    xml: "xml",
    yaml: "yaml",
    yml: "yaml",
  };
  return extension ? languages[extension] ?? "plaintext" : "plaintext";
}

function downloadTextFile(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name || "Untitled.txt";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FileEditor({
  tab,
  appearance,
  onDirtyChange,
  onSaved,
}: {
  tab: EditorTab;
  appearance: AppearanceSettings;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (document: { origin: EditorOrigin; path?: string; title: string }) => void;
}) {
  const [content, setContent] = useState(tab.initialContent ?? "");
  const [loaded, setLoaded] = useState(!tab.path || tab.origin === "browser");
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const saveRef = useRef<() => Promise<void>>(async () => undefined);
  const saveAsRef = useRef<() => Promise<void>>(async () => undefined);
  const monacoThemeUpdaterRef = useRef<((settings: AppearanceSettings) => void) | null>(null);

  useEffect(() => {
    monacoThemeUpdaterRef.current?.(appearance);
  }, [appearance.accentColor, appearance.theme]);

  useEffect(() => {
    if (!tab.path || tab.origin === "browser") return;
    let active = true;
    setLoaded(false);
    setError("");

    const load = async () => {
      try {
        const text = tab.origin === "remote"
          ? tab.connection?.sftpSessionId
            ? await invoke<string>("sftp_read_text", {
                sessionId: tab.connection.sftpSessionId,
                remotePath: tab.path,
              })
            : await invoke<string>("read_remote_text_file", {
              host: tab.connection?.host,
              username: tab.connection?.username,
              port: tab.connection?.port,
              remotePath: tab.path,
              privateKeyPath: tab.connection?.privateKeyPath,
            })
          : await invoke<string>("read_text_file", { path: tab.path });
        if (!active) return;
        setContent(text);
        setDirty(false);
        onDirtyChange(false);
      } catch (reason) {
        if (!active) return;
        const message = reason instanceof Error ? reason.message : String(reason);
        setLoadFailed(true);
        setError(message);
      } finally {
        if (active) setLoaded(true);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [tab.id]);

  const saveAs = async () => {
    if (!isTauriApp()) {
      downloadTextFile(tab.title, content);
      setDirty(false);
      onDirtyChange(false);
      return;
    }

    setSaving(true);
    setError("");
    try {
      const path = await chooseSavePath({
        defaultPath: tab.path ?? tab.title,
        filters: [{ name: "Text files", extensions: TEXT_FILE_EXTENSIONS }],
      });
      if (!path) return;
      await invoke("write_text_file", { path, content });
      const title = fileName(path);
      onSaved({ origin: "local", path, title });
      setDirty(false);
      onDirtyChange(false);
      setLoadFailed(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (!loaded || saving || loadFailed) return;
    if (!tab.path || tab.origin === "browser") {
      await saveAsRef.current();
      return;
    }

    setSaving(true);
    setError("");
    try {
      if (tab.origin === "remote" && tab.connection) {
        if (tab.connection.sftpSessionId) {
          await invoke("sftp_write_text", {
            sessionId: tab.connection.sftpSessionId,
            remotePath: tab.path,
            content,
          });
        } else {
          await invoke("write_remote_text_file", {
          host: tab.connection.host,
          username: tab.connection.username,
          port: tab.connection.port,
          remotePath: tab.path,
          privateKeyPath: tab.connection.privateKeyPath,
          content,
          });
        }
      } else {
        await invoke("write_text_file", { path: tab.path, content });
      }
      setDirty(false);
      onDirtyChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  saveRef.current = save;
  saveAsRef.current = saveAs;

  const handleEditorMount: OnMount = (editor, monaco) => {
    const updateTheme = (settings: AppearanceSettings) => {
      const theme = THEME_PRESETS.find((preset) => preset.id === settings.theme) ?? THEME_PRESETS[0];
      monaco.editor.defineTheme("iridium-appearance", {
        base: "vs-dark",
        inherit: true,
        rules: [],
        colors: {
          "editor.background": theme.editor,
          "editor.foreground": "#e6ebf4",
          "editorCursor.foreground": settings.accentColor,
          "editorLineNumber.foreground": "#778395",
          "editorLineNumber.activeForeground": settings.accentColor,
          "editor.selectionBackground": `${settings.accentColor}55`,
          "editor.inactiveSelectionBackground": `${settings.accentColor}26`,
          "editor.lineHighlightBackground": `${settings.accentColor}12`,
        },
      });
      monaco.editor.setTheme("iridium-appearance");
    };
    monacoThemeUpdaterRef.current = updateTheme;
    updateTheme(appearance);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveRef.current());
    editor.addCommand(
      monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS,
      () => void saveAsRef.current(),
    );
  };

  return (
    <section className="text-editor">
      <header className="text-editor-toolbar">
        <div className="text-editor-location">
          <span>{tab.origin === "remote" ? `${tab.connection?.label ?? "Remote"} · ${tab.path}` : tab.path ?? tab.title}</span>
          {dirty && <span className="editor-unsaved" aria-label="Unsaved changes">●</span>}
        </div>
        <div className="text-editor-actions">
          <span className={`editor-save-status ${error ? "error" : ""}`} role={error ? "alert" : "status"}>
            {error || (saving ? "Saving..." : dirty ? "Unsaved" : loaded ? "Saved" : "Loading...")}
          </span>
          <button type="button" onClick={() => void save()} disabled={!loaded || saving || loadFailed}>Save</button>
          <button type="button" onClick={() => void saveAs()} disabled={!loaded || saving}>Save as</button>
        </div>
      </header>
      <div className="text-editor-canvas">
        <Editor
          value={content}
          language={languageFromPath(tab.path ?? tab.title)}
          theme="iridium-appearance"
          onChange={(value) => {
            setContent(value ?? "");
            if (!dirty) {
              setDirty(true);
              onDirtyChange(true);
            }
          }}
          onMount={handleEditorMount}
          options={{
            automaticLayout: true,
            fontFamily: resolveCodeFont(appearance),
            fontSize: appearance.codeFontSize,
            minimap: { enabled: false },
            readOnly: !loaded,
            scrollBeyondLastLine: false,
            tabSize: 2,
            wordWrap: "off",
          }}
        />
      </div>
    </section>
  );
}
