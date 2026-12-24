import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useReactFlow } from "@xyflow/react";
import { useOpenSchemaDiagram } from "./useOpenSchemaDiagram";
import { useOpenSchemaDump } from "./useOpenSchemaDump";
import { useCompareSchema } from "./useCompareSchema";
import { comparableSavedConnections, savedConnectionLabel } from "../store/savedConnections";
import {
  AlignStartVertical,
  Boxes,
  Check,
  Command,
  Database,
  FileInput,
  FileOutput,
  FileText,
  FolderInput,
  FolderOutput,
  House,
  Link2,
  FileCode2,
  GitCompare,
  Keyboard,
  Network,
  PanelLeft,
  Replace,
  Play,
  RotateCcw,
  Save,
  Settings,
  Square,
  Undo2,
  Redo2,
  Star,
  StickyNote,
  Stethoscope,
  DatabaseZap,
} from "lucide-react";
import { useGraftStore } from "../store/useGraftStore";
import { isNoteNode, isSqlNode } from "../store/canvasModel";
import { pagesWithActiveCommitted } from "../store/projectSnapshot";
import { containsAllWords, excerptAround, searchWords } from "../domain/textSearch";
import { tagsSearchText } from "../domain/blockTags";
import { ARRANGEMENT_LABEL, type Arrangement } from "../domain/nodeArrangement";
import { BLOCK_TYPES, BLOCK_TYPE_LABEL } from "../canvas/nodes/blockChrome";
import { shortcutLabel } from "./shortcuts";
import { databaseChoices } from "../domain/projectDatabases";
import { describeConnection } from "../domain/connections";
import { activeConnection } from "../store/projectSnapshot";

interface PaletteEntry {
  id: string;
  section: "Commands" | "Blocks" | "Notes" | "Favorites";
  label: string;
  detail?: string;
  /** Searched but not shown in full: a block's whole SQL. */
  searchText?: string;
  /** Shown before the detail: the page of a block, when there are several. */
  context?: string;
  /** A block's tags as `#perf #v2.3`, shown beside the label and searched. */
  tags?: string;
  icon: ReactNode;
  run: () => void;
}

const MAX_SQL_PREVIEW = 70;
const PAGE_SWITCH_SETTLE_MS = 60;
const ICON_SIZE = 14;

function firstLine(text: string): string {
  return text.trim().split("\n")[0].slice(0, MAX_SQL_PREVIEW);
}

function sqlPreview(sql: string): string {
  return sql.replace(/\s+/g, " ").trim().slice(0, MAX_SQL_PREVIEW);
}

/** Everything the palette can do, in display order. */
function usePaletteEntries(): PaletteEntry[] {
  const nodes = useGraftStore((s) => s.nodes);
  const pages = useGraftStore((s) => s.pages);
  const activePageId = useGraftStore((s) => s.activePageId);
  const snippets = useGraftStore((s) => s.snippets);
  const focusedBlockId = useGraftStore((s) => s.focusedBlockId);
  const isInTransaction = useGraftStore((s) => s.isInTransaction);
  const canUndoCanvas = useGraftStore((s) => s.canUndoCanvas);
  const canRedoCanvas = useGraftStore((s) => s.canRedoCanvas);
  const isAutoSaveEnabled = useGraftStore((s) => s.isAutoSaveEnabled);
  const { fitView } = useReactFlow();
  const openSchemaDiagram = useOpenSchemaDiagram();
  const openSchemaDump = useOpenSchemaDump();
  const { compareWith, compareWithSqliteFile } = useCompareSchema();
  const connection = useGraftStore(activeConnection);
  const addedDatabases = useGraftStore((s) => s.addedDatabases);
  const mainConnection = useGraftStore((s) => s.connection);
  const activeDatabaseId = useGraftStore((s) => s.activeDatabaseId);
  const savedConnections = useGraftStore((s) => s.savedConnections);
  const actions = useGraftStore.getState;

  // Pages are read through actions() below; `nodes`, `pages` and
  // `activePageId` are dependencies so the entries follow edits and switches.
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
      { id: "new-note", section: "Commands", label: "New note", icon: <StickyNote size={ICON_SIZE} />, run: () => void actions().addNote() },
      {
        id: "diagnostics-zone",
        section: "Commands",
        label: "New diagnostics zone",
        detail: "running queries, locks, sizes, unused indexes",
        icon: <Stethoscope size={ICON_SIZE} />,
        run: () => {
          const zoneId = actions().addDiagnosticsZone();
          if (zoneId) void fitView({ nodes: [{ id: zoneId }], duration: 300, maxZoom: 1 });
        },
      },
      {
        id: "schema-diagram",
        section: "Commands",
        label: "Draw schema diagram",
        detail: "every table and its foreign keys, on a new page",
        icon: <Network size={ICON_SIZE} />,
        run: openSchemaDiagram,
      },
      {
        id: "schema-dump",
        section: "Commands",
        label: "Open schema as SQL",
        detail: "every table and view, rebuilt in one script block",
        icon: <FileCode2 size={ICON_SIZE} />,
        run: openSchemaDump,
      },
      ...comparableSavedConnections(savedConnections, connection).map((saved) => ({
        id: `compare-schema-${saved.id}`,
        section: "Commands" as const,
        label: `Compare schema with ${savedConnectionLabel(saved)}`,
        detail: "differences listed in a note",
        icon: <GitCompare size={ICON_SIZE} />,
        run: () => void compareWith(saved.connection, savedConnectionLabel(saved)),
      })),
      ...(connection?.engine === "sqlite"
        ? [
            {
              id: "compare-schema-file",
              section: "Commands" as const,
              label: "Compare schema with a SQLite file…",
              detail: "differences listed in a note",
              icon: <GitCompare size={ICON_SIZE} />,
              run: () => void compareWithSqliteFile(),
            },
          ]
        : []),
      { id: "run-all", section: "Commands", label: "Run all blocks", detail: shortcutLabel("Shift+Mod+R"), icon: <Play size={ICON_SIZE} />, run: () => void actions().runAll() },
      {
        id: "run-pending-migrations",
        section: "Commands",
        label: "Run pending migrations",
        detail: "migrations not applied to this database, or edited since",
        icon: <DatabaseZap size={ICON_SIZE} />,
        run: () => void actions().runPendingMigrations(),
      },
      {
        id: "keyboard-shortcuts",
        section: "Commands",
        label: "Keyboard shortcuts",
        detail: "? on the canvas",
        icon: <Keyboard size={ICON_SIZE} />,
        run: () => actions().setShortcutsOpen(true),
      },
      {
        id: "replace-in-blocks",
        section: "Commands",
        label: "Replace in all blocks…",
        detail: "every page",
        icon: <Replace size={ICON_SIZE} />,
        run: () => actions().setReplaceInBlocksOpen(true),
      },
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
      { id: "import", section: "Commands", label: "Import .sql, .csv or .json…", icon: <FileInput size={ICON_SIZE} />, run: () => void actions().importDataFile() },
      {
        id: "export-page-sql",
        section: "Commands",
        label: "Export page as SQL…",
        detail: "notes and blocks, in execution order",
        icon: <FileOutput size={ICON_SIZE} />,
        run: () => void actions().exportActivePage("sql"),
      },
      {
        id: "export-page-markdown",
        section: "Commands",
        label: "Export page as Markdown…",
        detail: "with the last results, for a review or a wiki",
        icon: <FileText size={ICON_SIZE} />,
        run: () => void actions().exportActivePage("markdown"),
      },
      {
        id: "export-page-html",
        section: "Commands",
        label: "Export page as HTML…",
        detail: "a standalone report to open, print or send",
        icon: <FileText size={ICON_SIZE} />,
        run: () => void actions().exportActivePage("html"),
      },
      {
        id: "import-migrations",
        section: "Commands",
        label: "Import a migrations folder…",
        detail: "one chained migration block per .sql file",
        icon: <FolderInput size={ICON_SIZE} />,
        run: () => void actions().importMigrationFolder(),
      },
      {
        id: "export-migrations",
        section: "Commands",
        label: "Export migrations as files…",
        detail: "001_name.sql, 002_… into a folder",
        icon: <FolderOutput size={ICON_SIZE} />,
        run: () => void actions().exportMigrationFiles(),
      },
      { id: "save", section: "Commands", label: "Save project", detail: shortcutLabel("Mod+S"), icon: <Save size={ICON_SIZE} />, run: () => void actions().saveProject() },
      {
        id: "toggle-auto-save",
        section: "Commands",
        label: isAutoSaveEnabled ? "Turn auto-save off" : "Turn auto-save on",
        detail: "saves a moment after each change",
        icon: <Save size={ICON_SIZE} />,
        run: () => actions().toggleAutoSave(),
      },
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

    // Ending a transaction only makes sense while one is open.
    const transactionCommands: PaletteEntry[] = isInTransaction
      ? [
          {
            id: "commit-transaction",
            section: "Commands",
            label: "Commit transaction",
            icon: <Check size={ICON_SIZE} />,
            run: () => void actions().endTransaction("commit"),
          },
          {
            id: "rollback-transaction",
            section: "Commands",
            label: "Roll back transaction",
            icon: <Undo2 size={ICON_SIZE} />,
            run: () => void actions().endTransaction("rollback"),
          },
        ]
      : [];

    const databaseCommands: PaletteEntry[] = [
      ...databaseChoices(mainConnection, addedDatabases)
        .filter((choice) => addedDatabases.length > 0 && choice.id !== activeDatabaseId)
        .map((choice) => ({
          id: `explore-database-${choice.id ?? "main"}`,
          section: "Commands" as const,
          label: `Explore database: ${choice.name}`,
          detail: describeConnection(choice.connection),
          icon: <Database size={ICON_SIZE} />,
          run: () => void actions().exploreDatabase(choice.id),
        })),
      {
        id: "add-database",
        section: "Commands",
        label: "Add a database to the project…",
        icon: <Database size={ICON_SIZE} />,
        run: () => actions().setProjectSettingsOpen(true),
      },
    ];

    const historyCommands: PaletteEntry[] = [
      ...(canUndoCanvas
        ? [
            {
              id: "undo-canvas",
              section: "Commands" as const,
              label: "Undo canvas change",
              detail: shortcutLabel("Mod+Z"),
              icon: <Undo2 size={ICON_SIZE} />,
              run: () => actions().undoCanvasChange(),
            },
          ]
        : []),
      ...(canRedoCanvas
        ? [
            {
              id: "redo-canvas",
              section: "Commands" as const,
              label: "Redo canvas change",
              detail: shortcutLabel("Shift+Mod+Z"),
              icon: <Redo2 size={ICON_SIZE} />,
              run: () => actions().redoCanvasChange(),
            },
          ]
        : []),
    ];

    // Lining nodes up only makes sense for a multi-selection.
    const selectedNodeCount = nodes.filter((node) => node.selected).length;
    const arrangementCommands: PaletteEntry[] =
      selectedNodeCount >= 2
        ? (Object.keys(ARRANGEMENT_LABEL) as Arrangement[]).map((arrangement) => ({
            id: `arrange-${arrangement}`,
            section: "Commands",
            label: ARRANGEMENT_LABEL[arrangement],
            detail: `${selectedNodeCount} selected nodes`,
            icon: <AlignStartVertical size={ICON_SIZE} />,
            run: () => actions().arrangeSelectedNodes(arrangement),
          }))
        : [];

    // Picking a block or a note on another page opens that page first.
    const showOnPage = (pageId: string, nodeId: string, onShown?: () => void) => {
      const show = () => {
        onShown?.();
        void fitView({ nodes: [{ id: nodeId }], duration: 300, maxZoom: 1.1, padding: 0.4 });
      };
      if (pageId === actions().activePageId) return show();
      actions().switchPage(pageId);
      // React Flow measures the page's nodes on the next frames.
      window.setTimeout(show, PAGE_SWITCH_SETTLE_MS);
    };

    const hasSeveralPages = pages.length > 1;
    const committedPages = pagesWithActiveCommitted(actions());
    const blocks: PaletteEntry[] = committedPages.flatMap((page) =>
      page.nodes.filter(isSqlNode).map((block) => ({
        id: `block-${block.id}`,
        section: "Blocks" as const,
        label: block.data.title,
        detail: sqlPreview(block.data.sql),
        context: hasSeveralPages ? page.name : undefined,
        searchText: block.data.sql,
        tags: tagsSearchText(block.data.tags),
        icon: <span className={`type-dot type-dot--${block.data.blockType}`} />,
        run: () => showOnPage(page.id, block.id, () => actions().setFocusedBlock(block.id)),
      })),
    );

    const notes: PaletteEntry[] = committedPages.flatMap((page) =>
      page.nodes
        .filter(isNoteNode)
        .filter((note) => note.data.text.trim() !== "")
        .map((note) => ({
          id: `note-${note.id}`,
          section: "Notes" as const,
          label: firstLine(note.data.text),
          context: hasSeveralPages ? page.name : undefined,
          searchText: note.data.text,
          icon: <StickyNote size={ICON_SIZE} />,
          run: () => showOnPage(page.id, note.id),
        })),
    );

    const favorites: PaletteEntry[] = snippets.map((snippet) => ({
      id: `snippet-${snippet.id}`,
      section: "Favorites",
      label: `{{${snippet.name}}}`,
      detail: focusedBlockId ? "insert reference" : "open as a block",
      icon: <Star size={ICON_SIZE} className="is-favorite" />,
      run: () =>
        focusedBlockId ? actions().insertSnippetReference(snippet.id) : actions().addBlockFromSnippet(snippet.id),
    }));

    return [...transactionCommands, ...historyCommands, ...databaseCommands, ...arrangementCommands, ...commands, ...blocks, ...notes, ...favorites];
  }, [nodes, pages, activePageId, snippets, focusedBlockId, isInTransaction, canUndoCanvas, canRedoCanvas, isAutoSaveEnabled, fitView, openSchemaDiagram, openSchemaDump, compareWith, compareWithSqliteFile, connection, mainConnection, addedDatabases, activeDatabaseId, savedConnections, actions]);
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
    setQuery(useGraftStore.getState().paletteInitialQuery);
    setActiveIndex(0);
    inputRef.current?.focus();
  }, [isOpen]);

  const words = useMemo(() => searchWords(query), [query]);
  const matches = useMemo(
    () =>
      entries.filter((entry) =>
        containsAllWords(
          `${entry.label} ${entry.tags ?? ""} ${entry.context ?? ""} ${entry.detail ?? ""} ${entry.searchText ?? ""} ${entry.section}`,
          words,
        ),
      ),
    [entries, words],
  );
  // A block found by its SQL shows where the words are, not just its first line.
  const detailOf = (entry: PaletteEntry) => {
    const excerpt = entry.searchText && words.length > 0 ? excerptAround(entry.searchText, words, MAX_SQL_PREVIEW) : null;
    const detail = excerpt ?? entry.detail;
    return entry.context ? `${entry.context} · ${detail ?? ""}` : detail;
  };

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
            placeholder="Type a command, or search every block and note…"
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
                {entry.tags && <span className="palette__tags">{entry.tags}</span>}
                {detailOf(entry) && <span className="palette__detail">{detailOf(entry)}</span>}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
