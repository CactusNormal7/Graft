import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useReactFlow } from "@xyflow/react";
import { Boxes, Command, FileInput, House, Link2, PanelLeft, Play, RotateCcw, Save, Settings, Square, Star } from "lucide-react";
import { useGraftStore } from "../store/useGraftStore";
import { isSqlNode } from "../store/canvasModel";
import { BLOCK_TYPES, BLOCK_TYPE_LABEL } from "../canvas/nodes/blockChrome";
import { shortcutLabel } from "./shortcuts";

interface PaletteEntry {
  id: string;
  section: "Commands" | "Blocks" | "Favorites";
  label: string;
  detail?: string;
  icon: ReactNode;
  run: () => void;
}

const MAX_SQL_PREVIEW = 70;
const ICON_SIZE = 14;

function sqlPreview(sql: string): string {
  return sql.replace(/\s+/g, " ").trim().slice(0, MAX_SQL_PREVIEW);
}

/** Everything the palette can do, in display order. */
function usePaletteEntries(): PaletteEntry[] {
  const nodes = useGraftStore((s) => s.nodes);
  const snippets = useGraftStore((s) => s.snippets);
  const focusedBlockId = useGraftStore((s) => s.focusedBlockId);
  const { fitView } = useReactFlow();
  const actions = useGraftStore.getState;

  return useMemo(() => {
    const commands: PaletteEntry[] = [
      ...BLOCK_TYPES.map((blockType) => ({
        id: `new-${blockType}`,
        section: "Commands" as const,
        label: `New ${BLOCK_TYPE_LABEL[blockType].toLowerCase()} block`,
        icon: <span className={`type-dot type-dot--${blockType}`} />,
        run: () => void actions().addBlock(blockType),
      })),
      { id: "new-zone", section: "Commands", label: "New zone", icon: <Boxes size={ICON_SIZE} />, run: () => actions().addGroup() },
      { id: "run-all", section: "Commands", label: "Run all blocks", detail: shortcutLabel("Shift+Mod+R"), icon: <Play size={ICON_SIZE} />, run: () => void actions().runAll() },
      {
        id: "toggle-dependencies",
        section: "Commands",
        label: "Show / hide detected dependencies",
        icon: <Link2 size={ICON_SIZE} />,
        run: () => actions().toggleDependencyLinks(),
      },
      {
        id: "cancel-query",
        section: "Commands",
        label: "Cancel running query",
        detail: "PostgreSQL and MySQL",
        icon: <Square size={ICON_SIZE} />,
        run: () => void actions().cancelRunningQuery(),
      },
      {
        id: "reset-session",
        section: "Commands",
        label: "Reset database session",
        detail: "Drops temp tables, settings, open transaction",
        icon: <RotateCcw size={ICON_SIZE} />,
        run: () => void actions().resetDatabaseSession(),
      },
      {
        id: "toggle-sidebar",
        section: "Commands",
        label: "Show / hide sidebar",
        detail: shortcutLabel("Mod+B"),
        icon: <PanelLeft size={ICON_SIZE} />,
        run: () => actions().toggleSidebar(),
      },
      { id: "import", section: "Commands", label: "Import .sql or .json…", icon: <FileInput size={ICON_SIZE} />, run: () => void actions().importDataFile() },
      { id: "save", section: "Commands", label: "Save project", detail: shortcutLabel("Mod+S"), icon: <Save size={ICON_SIZE} />, run: () => void actions().saveProject() },
      {
        id: "settings",
        section: "Commands",
        label: "Project settings…",
        detail: shortcutLabel("Mod+,"),
        icon: <Settings size={ICON_SIZE} />,
        run: () => actions().setProjectSettingsOpen(true),
      },
      { id: "home", section: "Commands", label: "Go to projects", icon: <House size={ICON_SIZE} />, run: () => actions().goHome() },
    ];

    const blocks: PaletteEntry[] = nodes.filter(isSqlNode).map((block) => ({
      id: `block-${block.id}`,
      section: "Blocks",
      label: block.data.title,
      detail: sqlPreview(block.data.sql),
      icon: <span className={`type-dot type-dot--${block.data.blockType}`} />,
      run: () => {
        actions().setFocusedBlock(block.id);
        void fitView({ nodes: [{ id: block.id }], duration: 300, maxZoom: 1.1, padding: 0.4 });
      },
    }));

    const favorites: PaletteEntry[] = snippets.map((snippet) => ({
      id: `snippet-${snippet.id}`,
      section: "Favorites",
      label: `{{${snippet.name}}}`,
      detail: focusedBlockId ? "insert reference" : "open as a block",
      icon: <Star size={ICON_SIZE} className="is-favorite" />,
      run: () =>
        focusedBlockId ? actions().insertSnippetReference(snippet.id) : actions().addBlockFromSnippet(snippet.id),
    }));

    return [...commands, ...blocks, ...favorites];
  }, [nodes, snippets, focusedBlockId, fitView, actions]);
}

/** ⌘K / Ctrl+K: run a command, jump to a block, or use a favorite. */
export function CommandPalette() {
  const isOpen = useGraftStore((s) => s.isPaletteOpen);
  const setPaletteOpen = useGraftStore((s) => s.setPaletteOpen);
  const entries = usePaletteEntries();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setActiveIndex(0);
    inputRef.current?.focus();
  }, [isOpen]);

  const matches = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter((entry) => {
      const haystack = `${entry.label} ${entry.detail ?? ""} ${entry.section}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }, [entries, query]);

  if (!isOpen) return null;

  const choose = (entry: PaletteEntry) => {
    setPaletteOpen(false);
    entry.run();
  };

  return (
    <div className="palette-backdrop" onMouseDown={() => setPaletteOpen(false)}>
      <div className="palette" onMouseDown={(event) => event.stopPropagation()}>
        <div className="palette__search">
          <Command size={15} />
          <input
            ref={inputRef}
            placeholder="Type a command, a block or a favorite…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((index) => Math.min(matches.length - 1, index + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(0, index - 1));
              } else if (event.key === "Enter" && matches[activeIndex]) {
                event.preventDefault();
                choose(matches[activeIndex]);
              } else if (event.key === "Escape") {
                setPaletteOpen(false);
              }
            }}
          />
        </div>
        <div className="palette__list">
          {matches.length === 0 && <div className="palette__empty">Nothing matches “{query}”.</div>}
          {matches.map((entry, index) => (
            <div key={entry.id}>
              {(index === 0 || matches[index - 1].section !== entry.section) && (
                <div className="palette__section">{entry.section}</div>
              )}
              <button
                className={`palette__item${index === activeIndex ? " is-active" : ""}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(entry)}
              >
                <span className="palette__icon">{entry.icon}</span>
                <span className="palette__label">{entry.label}</span>
                {entry.detail && <span className="palette__detail">{entry.detail}</span>}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
