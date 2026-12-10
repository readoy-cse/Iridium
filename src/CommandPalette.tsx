import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownLeft, Search, type LucideIcon } from "lucide-react";
import "./overlays.css";

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  icon: LucideIcon;
  /** Extra words that should match the search. */
  keywords?: string;
  /** Shortcut or short note shown on the right. */
  hint?: string;
  run: () => void;
}

export function CommandPalette({ commands, onClose }: { commands: PaletteCommand[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return commands;
    return commands.filter((command) => {
      const haystack = `${command.label} ${command.group} ${command.keywords ?? ""}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }, [commands, query]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const run = (command: PaletteCommand | undefined) => {
    if (!command) return;
    onClose();
    command.run();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setIndex((value) => (results.length ? (value + 1) % results.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((value) => (results.length ? (value - 1 + results.length) % results.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(results[index]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  let lastGroup = "";
  return (
    <div className="palette-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(event) => event.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="palette-search">
          <Search size={17} />
          <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search commands, hosts and tools…" spellCheck={false} aria-label="Search commands" />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-results" ref={listRef} role="listbox">
          {results.length === 0 && <p className="palette-empty">No commands match “{query}”.</p>}
          {results.map((command, position) => {
            const Glyph = command.icon;
            const heading = command.group !== lastGroup ? command.group : null;
            lastGroup = command.group;
            return (
              <div key={command.id}>
                {heading && <h3>{heading}</h3>}
                <button
                  type="button"
                  role="option"
                  aria-selected={position === index}
                  data-index={position}
                  className={`palette-item${position === index ? " active" : ""}`}
                  onMouseMove={() => position !== index && setIndex(position)}
                  onClick={() => run(command)}
                >
                  <span className="palette-icon"><Glyph size={15} /></span>
                  <span className="palette-label">{command.label}</span>
                  {command.hint && <kbd>{command.hint}</kbd>}
                </button>
              </div>
            );
          })}
        </div>
        <footer className="palette-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
          <span><kbd><CornerDownLeft size={10} /></kbd> Run</span>
          <span className="palette-footer-end"><kbd>Win</kbd><kbd>Space</kbd> or <kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>P</kbd></span>
        </footer>
      </section>
    </div>
  );
}
