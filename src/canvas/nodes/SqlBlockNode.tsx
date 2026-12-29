import { useCallback, useMemo, useState } from "react";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import {
  FileOutput,
  ArrowDownToLine,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Copy,
  FileDown,
  FileCode2,
  GitCompare,
  ListEnd,
  MoreHorizontal,
  PanelRight,
  Pencil,
  History,
  Network,
  Play,
  Square,
  Star,
  Tag,
  Undo2,
  RefreshCw,
  Trash2,
  WandSparkles,
  Workflow,
  Scissors,
  DatabaseZap,
  Gauge,
} from "lucide-react";
import { useGraftStore, type SqlNode } from "../../store/useGraftStore";
import {
  connectionOfBlock,
  dialectOfBlock,
  isOnActiveDatabase,
  pagesWithActiveCommitted,
} from "../../store/projectSnapshot";
import { BlockDatabaseChip } from "./BlockDatabaseChip";
import type { DbSchema, EnumInfo } from "../../types";
import { isInMultiSelection, isSqlNode } from "../../store/canvasModel";
import { collectTags } from "../../domain/blockTags";
import { activeBlockTag } from "../../store/activeBlockTag";
import { findBlockCreatingTable, knownTablesKey } from "../../store/knownTables";
import { SqlEditor } from "../../components/SqlEditor";
import { revealInEditor } from "../../components/editorRegistry";
import { lineNumberAt, type SqlErrorRange } from "../../domain/sqlErrorLocation";
import { ContextMenu, type MenuAction } from "../../components/ui/ContextMenu";
import { TextPrompt } from "../../components/ui/TextPrompt";
import { shortcutLabel } from "../../components/shortcuts";
import { ResultTable } from "../results/ResultTable";
import { usePlan } from "../results/usePlan";
import { useCanvasNavigation } from "../useCanvasNavigation";
import { normalizeResultView, type ChartConfig, type TextRange } from "../../types";
import { BlockConnectors } from "./BlockConnectors";
import { RunHistoryModal } from "./RunHistoryModal";
import { BlockTagsModal } from "./BlockTagsModal";
import { BlockParameters } from "./BlockParameters";
import { queryParameterNames } from "../../domain/queryParameters";
import { expandSnippets } from "../../domain/snippets";
import { resultExportActions } from "./resultExportActions";
import { holdsRowChanges } from "../../domain/rowChanges";
import {
  AppliedChangesChip,
  BLOCK_TYPES,
  BLOCK_TYPE_LABEL,
  BlockTypeBadge,
  MigrationStateChip,
  ResultFooter,
  ResultViewSwitcher,
  StatementResultSwitcher,
  StatusPill,
} from "./blockChrome";
import { ClaudeRunStrip } from "./ClaudeRunStrip";
import { useEditableTitle } from "./useEditableTitle";
import { migrationState } from "../../domain/migrationStatus";
import { explainAnalyzeRefusal } from "../../domain/explainPlan";
import { migrationTarget } from "../../store/pendingMigrations";
import { isResultBeingEdited } from "../../store/pendingRowEdits";
import { mayModifyDatabase } from "../../domain/sqlStatements";
import { AUTO_REFRESH_CHOICES_SECONDS, AUTO_REFRESH_WRITE_REFUSAL } from "../../store/slices/autoRefreshSlice";

const MIN_SIZE = { width: 320, height: 160 };
const MENU_ICON_SIZE = 14;
const SECONDS_PER_MINUTE = 60;

/** `5 s`, `1 min`. */
function secondsLabel(seconds: number): string {
  return seconds < SECONDS_PER_MINUTE ? `${seconds} s` : `${seconds / SECONDS_PER_MINUTE} min`;
}

const NO_SCHEMA: Record<string, string[]> = {};
const NO_TABLES: DbSchema = [];
const NO_ENUMS: EnumInfo[] = [];

type MenuAnchor = { x: number; y: number; kind: "block" | "type" };

function anchorBelow(event: React.MouseEvent): { x: number; y: number } {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: rect.left, y: rect.bottom + 4 };
}

/** A SQL block: header (type, title, status, run), editor, and inline result. */
export function SqlBlockNode({ id, data, selected }: NodeProps<SqlNode>) {
  // The explorer's structure only describes the database it shows: on another one, it would mislead.
  const isOnExploredDatabase = useGraftStore((s) => isOnActiveDatabase(s, data));
  const schema = useGraftStore((s) => (isOnExploredDatabase ? s.schema : NO_SCHEMA));
  const schemaTables = useGraftStore((s) => (isOnExploredDatabase ? s.dbSchema : NO_TABLES));
  const enumTypes = useGraftStore((s) => (isOnExploredDatabase ? s.dbEnums : NO_ENUMS));
  const knownTablesText = useGraftStore((s) => (isOnExploredDatabase ? knownTablesKey(s) : ""));
  const knownTables = useMemo(
    () => new Set(knownTablesText === "" ? [] : knownTablesText.split("\n")),
    [knownTablesText],
  );
  const engine = useGraftStore((s) => dialectOfBlock(s, data));
  const isRunningBatch = useGraftStore((s) => s.isRunningBatch);
  const autoRefreshSeconds = useGraftStore((s) => s.autoRefreshSeconds[id]);
  const isAutoRefreshPaused = useGraftStore((s) => s.autoRefreshSeconds[id] !== undefined && isResultBeingEdited(s, id));
  const hasLinksAfter = useGraftStore((s) =>
    s.edges.some((edge) => edge.source === id && edge.data?.kind === "flow"),
  );
  const hasLinksBefore = useGraftStore((s) =>
    s.edges.some((edge) => edge.target === id && edge.data?.kind === "flow"),
  );
  const actions = useGraftStore.getState;
  const snippets = useGraftStore((s) => s.snippets);
  const parameterNames = useMemo(() => queryParameterNames(expandSnippets(data.sql, snippets)), [data.sql, snippets]);
  const { goToNode } = useCanvasNavigation();
  const activeTag = useGraftStore(activeBlockTag);
  const currentMigrationTarget = useGraftStore((s) => migrationTarget(connectionOfBlock(s, data)));
  const isFilteredOut = activeTag !== null && !data.tags?.includes(activeTag);

  const tableJump = (tableName: string) => {
    const creatorId = findBlockCreatingTable(actions().nodes, tableName, id);
    return creatorId ? () => goToNode(creatorId) : null;
  };

  const isMigration = data.blockType === "migration";
  const appliedState = migrationState(data.appliedMigration, data.sql, currentMigrationTarget);
  const isCollapsed = data.collapsed === true;
  const isResultSeparate = data.emitToBlock === true;
  const isBusy = data.status === "running" || data.status === "queued";
  const resultView = normalizeResultView(data.resultView);
  const hasPlan = usePlan(data.result, data.databaseId) !== null;
  const hasInlineResult = !isResultSeparate && data.status === "success" && data.result !== null;
  const hasResultRows = (data.result?.rows.length ?? 0) > 0 || data.linkedResultId != null;

  const title = useEditableTitle(data.title, (next) => actions().renameBlock(id, next));
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const [isNamingFavorite, setNamingFavorite] = useState(false);
  const [isHistoryOpen, setHistoryOpen] = useState(false);
  const [isTagsOpen, setTagsOpen] = useState(false);
  const history = data.history ?? [];
  const tags = data.tags ?? [];

  // Stable identity so the memoized <ResultTable> skips editor keystrokes.
  const handleChartConfig = useCallback(
    (config: ChartConfig) => actions().setChartConfig(id, config),
    [id, actions],
  );

  const hasDisplayedColumns = (data.result?.columns.length ?? 0) > 0 || data.linkedResultId != null;
  const run = () => void actions().runBlock(id);
  const runFromEditor = (selection?: TextRange) => void actions().runBlock(id, selection);
  const runChain = () => void actions().runChain(id);

  // Read when the menu renders (opening it re-renders): pages rarely change.
  const otherPages = actions().pages.filter((page) => page.id !== actions().activePageId);
  const moveToPageActions: MenuAction[] = otherPages.map((page) => ({
    label: `Move to ${page.name}`,
    icon: <FileOutput size={MENU_ICON_SIZE} />,
    hint: "Links to blocks on this page are removed",
    onClick: () => actions().moveBlockToPage(id, page.id),
  }));

  function explainAnalyzeAction(): MenuAction {
    const refusal = explainAnalyzeRefusal(data.sql, engine);
    return {
      label: "Explain analyze",
      icon: <Gauge size={MENU_ICON_SIZE} />,
      hint: refusal ?? "Runs the query to show real row counts and timings beside the estimates",
      disabled: refusal !== null,
      onClick: () => void actions().explainBlock(id, true),
    };
  }

  function migrationMarkAction(): MenuAction {
    const isApplied = appliedState === "applied";
    return {
      label: isApplied ? "Mark as not applied" : "Mark as applied",
      icon: <DatabaseZap size={MENU_ICON_SIZE} />,
      hint: isApplied ? "It runs again with Run pending migrations" : "Already run on this database by another tool",
      onClick: () => actions().setMigrationApplied(id, !isApplied),
    };
  }

  function autoRefreshActions(): MenuAction[] {
    const refusal = mayModifyDatabase(data.sql) ? AUTO_REFRESH_WRITE_REFUSAL : null;
    return AUTO_REFRESH_CHOICES_SECONDS.map((seconds) => {
      const isChosen = autoRefreshSeconds === seconds;
      return {
        label: `Refresh every ${secondsLabel(seconds)}`,
        icon: <RefreshCw size={MENU_ICON_SIZE} />,
        isChecked: isChosen,
        hint: refusal ?? (isChosen ? "Click again to stop" : "Re-runs it on its own, for this session"),
        disabled: refusal !== null,
        onClick: () => actions().setAutoRefresh(id, isChosen ? null : seconds),
      };
    });
  }

  const rollbackAction: MenuAction = {
    label: "Draft rollback",
    icon: <Undo2 size={MENU_ICON_SIZE} />,
    hint: "Undoes created objects, added columns and renames, in a new block to review (nothing is run)",
    onClick: () => actions().addRollbackBlock(id),
  };

  const blockMenu: MenuAction[] = [
    { label: "Run", icon: <Play size={MENU_ICON_SIZE} />, shortcut: shortcutLabel("Mod+Enter"), onClick: run },
    {
      label: "Run chain",
      icon: <Workflow size={MENU_ICON_SIZE} />,
      shortcut: shortcutLabel("Shift+Mod+Enter"),
      hint: "Run this block, then every block linked after it",
      disabled: !hasLinksAfter,
      onClick: runChain,
    },
    {
      label: "Run up to here",
      icon: <ArrowDownToLine size={MENU_ICON_SIZE} />,
      hint: "Run every block linked before this one, then this one",
      disabled: !hasLinksBefore,
      onClick: () => void actions().runUpTo(id),
    },
    {
      label: "Explain plan",
      icon: <Network size={MENU_ICON_SIZE} />,
      hint: "Show how the database would run it, in a new block (nothing is executed)",
      onClick: () => void actions().explainBlock(id),
    },
    ...(engine === "postgres" ? [explainAnalyzeAction()] : []),
    ...(isMigration ? [] : autoRefreshActions()),
    { separator: true },
    {
      label: "Format SQL",
      icon: <WandSparkles size={MENU_ICON_SIZE} />,
      shortcut: shortcutLabel("Shift+Alt+F"),
      onClick: () => actions().formatBlockSql(id),
    },
    { label: "Rename", icon: <Pencil size={MENU_ICON_SIZE} />, onClick: title.startEditing },
    { label: "Tags…", icon: <Tag size={MENU_ICON_SIZE} />, onClick: () => setTagsOpen(true) },
    { label: "Duplicate", icon: <Copy size={MENU_ICON_SIZE} />, onClick: () => actions().duplicateBlock(id) },
    {
      label: "Split into one block per statement",
      icon: <Scissors size={MENU_ICON_SIZE} />,
      hint: "Chained by execution links, so Run chain still runs them in order",
      onClick: () => actions().splitBlockIntoStatements(id),
    },
    ...(isMigration ? [migrationMarkAction(), rollbackAction] : []),
    ...moveToPageActions,
    {
      label: isCollapsed ? "Expand" : "Collapse",
      icon: isCollapsed ? <ChevronDown size={MENU_ICON_SIZE} /> : <ChevronRight size={MENU_ICON_SIZE} />,
      onClick: () => actions().toggleCollapse(id),
    },
    { label: "Save as favorite…", icon: <Star size={MENU_ICON_SIZE} />, onClick: () => setNamingFavorite(true) },
    {
      label: "Run history…",
      icon: <History size={MENU_ICON_SIZE} />,
      hint: history.length === 0 ? "Run the block first" : `${history.length} run(s) this session`,
      disabled: history.length === 0,
      onClick: () => setHistoryOpen(true),
    },
    {
      label: "Copy SQL",
      icon: <ClipboardCopy size={MENU_ICON_SIZE} />,
      onClick: () => void navigator.clipboard.writeText(data.sql),
    },
    { separator: true },
    {
      label: "Show result in a separate block",
      icon: <PanelRight size={MENU_ICON_SIZE} />,
      isChecked: isResultSeparate,
      onClick: () => actions().setResultInSeparateBlock(id, !isResultSeparate),
    },
    // A separate result block holds the result: the store reads it from there.
    ...resultExportActions(id, hasDisplayedColumns),
    data.baseline
      ? {
          label: "Clear the baseline",
          icon: <GitCompare size={MENU_ICON_SIZE} />,
          onClick: () => actions().setResultBaseline(id, false),
        }
      : {
          label: "Keep this result as baseline",
          icon: <GitCompare size={MENU_ICON_SIZE} />,
          hint: "The next runs mark the rows added, removed or changed since",
          disabled: !hasDisplayedColumns,
          onClick: () => actions().setResultBaseline(id, true),
        },
    {
      label: "Generate INSERTs as a new block",
      icon: <FileCode2 size={MENU_ICON_SIZE} />,
      disabled: !hasResultRows,
      onClick: () => actions().generateInserts(id),
    },
    {
      label: "Copy INSERTs",
      icon: <ListEnd size={MENU_ICON_SIZE} />,
      disabled: !hasResultRows,
      onClick: () => void actions().copyInserts(id),
    },
    {
      label: "Export INSERTs (.sql)…",
      icon: <FileDown size={MENU_ICON_SIZE} />,
      disabled: !hasResultRows,
      onClick: () => void actions().exportInserts(id),
    },
    { separator: true },
    {
      label: "Delete",
      icon: <Trash2 size={MENU_ICON_SIZE} />,
      shortcut: shortcutLabel("Del"),
      danger: true,
      onClick: () => actions().deleteNodes([id]),
    },
  ];

  const typeMenu: MenuAction[] = BLOCK_TYPES.map((blockType) => ({
    label: BLOCK_TYPE_LABEL[blockType],
    isChecked: blockType === data.blockType,
    icon: <span className={`type-dot type-dot--${blockType}`} />,
    onClick: () => actions().setBlockType(id, blockType),
  }));

  const openContextMenu = (event: React.MouseEvent) => {
    // Left to the canvas, which offers to arrange the whole selection.
    if (isInMultiSelection(actions().nodes, id)) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, kind: "block" });
  };

  return (
    <div
      className={`block block--sql block--${data.blockType}${selected ? " is-selected" : ""}${isCollapsed ? " is-collapsed" : ""}${isFilteredOut ? " is-filtered-out" : ""} is-${data.status}`}
      onContextMenu={openContextMenu}
    >
      <NodeResizer
        minWidth={MIN_SIZE.width}
        minHeight={MIN_SIZE.height}
        isVisible={!isCollapsed}
        lineClassName="block-resize-line"
        handleClassName="block-resize-handle"
        onResizeEnd={(_event, size) => actions().resizeNode(id, size.width, size.height)}
      />
      <BlockConnectors blockId={id} />

      <header className="block-header">
        <button
          className="icon-button icon-button--sm nodrag"
          title={isCollapsed ? "Expand" : "Collapse"}
          onClick={() => actions().toggleCollapse(id)}
        >
          {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        </button>
        <BlockTypeBadge
          blockType={data.blockType}
          onClick={(event) => setMenu({ ...anchorBelow(event), kind: "type" })}
        />
        {title.isEditing ? (
          <input autoFocus className="block-title-input nodrag" {...title.inputProps} />
        ) : (
          <span className="block-title" title="Double-click to rename" onDoubleClick={title.startEditing}>
            {data.title}
          </span>
        )}
        <BlockDatabaseChip blockId={id} databaseId={data.databaseId} />
        {isMigration && <MigrationStateChip state={appliedState} application={data.appliedMigration} />}
        {data.rowChanges?.appliedAt && holdsRowChanges(data) && (
          <AppliedChangesChip appliedAt={data.rowChanges.appliedAt} />
        )}
        <StatusPill status={data.status} />
        {autoRefreshSeconds !== undefined && (
          <button
            className="auto-refresh-chip nodrag"
            title={
              isAutoRefreshPaused
                ? "Refresh paused while you edit the result: click to stop"
                : `Refreshing every ${secondsLabel(autoRefreshSeconds)}: click to stop`
            }
            onClick={() => actions().setAutoRefresh(id, null)}
          >
            <RefreshCw size={10} />
            {isAutoRefreshPaused ? "Paused" : secondsLabel(autoRefreshSeconds)}
          </button>
        )}

        <div className="block-header__actions nodrag">
          {hasLinksAfter && (
            <button
              className="icon-button icon-button--sm"
              title={`Run chain (${shortcutLabel("Shift+Mod+Enter")})`}
              disabled={isBusy || isRunningBatch}
              onClick={runChain}
            >
              <Workflow size={14} />
            </button>
          )}
          <button
            className="icon-button icon-button--sm"
            title="More actions"
            onClick={(event) => setMenu({ ...anchorBelow(event), kind: "block" })}
          >
            <MoreHorizontal size={14} />
          </button>
          {data.status === "running" ? (
            <button
              className="run-button is-cancel"
              title="Cancel the running statement"
              onClick={() => void actions().cancelRunningQuery()}
            >
              <Square size={10} fill="currentColor" />
            </button>
          ) : (
            <button
              className="run-button"
              title={`Run (${shortcutLabel("Mod+Enter")})`}
              disabled={isBusy}
              onClick={run}
            >
              <Play size={12} fill="currentColor" />
            </button>
          )}
        </div>
      </header>

      {!isCollapsed && tags.length > 0 && (
        <div className="block-tags nodrag">
          {tags.map((tag) => (
            <button
              key={tag}
              className="tag-chip"
              title={`Show the blocks tagged #${tag} in the sidebar`}
              onClick={() => actions().filterBlocksByTag(tag)}
            >
              #{tag}
            </button>
          ))}
        </div>
      )}

      {!isCollapsed && (
        <div className="block-editor">
          <SqlEditor
            blockId={id}
            value={data.sql}
            schema={schema}
            engine={engine}
            schemaTables={schemaTables}
            enumTypes={enumTypes}
            knownTables={knownTables}
            errorRange={data.errorRange}
            onChange={(sql) => actions().updateSql(id, sql)}
            onRun={runFromEditor}
            onRunChain={runChain}
            onFormat={() => actions().formatBlockSql(id)}
            onFocus={() => actions().setFocusedBlock(id)}
            onLeave={() => actions().selectOnlyBlock(id)}
            tableJump={tableJump}
          />
        </div>
      )}

      {!isCollapsed && parameterNames.length > 0 && (
        <BlockParameters
          blockId={id}
          names={parameterNames}
          values={data.parameterValues}
          onRun={() => runFromEditor()}
        />
      )}

      {!isCollapsed && data.claudeRun && <ClaudeRunStrip run={data.claudeRun} sql={data.sql} />}

      {!isCollapsed && data.status === "error" && data.error && !isResultSeparate && (
<BlockError blockId={id} sql={data.sql} error={data.error} errorRange={data.errorRange ?? null} />
      )}

      {!isCollapsed && hasInlineResult && data.result && (
        <>
          {data.result.columns.length > 0 && (
            <div className="block-result">
              <div className="block-result__toolbar nodrag">
                <StatementResultSwitcher
                  result={data.result}
                  onShow={(index) => actions().showStatementResult(id, index)}
                />
                <ResultViewSwitcher
                  view={resultView}
                  onChange={(view) => actions().setResultView(id, view)}
                  hasPlan={hasPlan}
                />
              </div>
              <ResultTable
                holderId={id}
                result={data.result}
                rowEdits={data.rowEdits}
                view={resultView}
                chartConfig={data.chartConfig}
                onChartConfigChange={handleChartConfig}
                baseline={data.baseline}
              />
            </div>
          )}
          <ResultFooter result={data.result} />
        </>
      )}

      {!isCollapsed && isResultSeparate && !data.linkedResultId && (
        <footer className="block-footer text-muted">The result will open in its own block when you run.</footer>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          actions={menu.kind === "type" ? typeMenu : blockMenu}
          onClose={() => setMenu(null)}
        />
      )}
      {isHistoryOpen && (
        <RunHistoryModal
          blockTitle={data.title}
          currentSql={data.sql}
          history={history}
          onRestore={(sql) => {
            actions().updateSql(id, sql);
            setHistoryOpen(false);
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {isTagsOpen && (
        <BlockTagsModal
          blockTitle={data.title}
          tags={tags}
          projectTags={collectTags(
            pagesWithActiveCommitted(actions()).flatMap((page) => page.nodes.filter(isSqlNode).map((node) => node.data)),
          )}
          onChange={(newTags) => actions().setBlockTags(id, newTags)}
          onClose={() => setTagsOpen(false)}
        />
      )}
      {isNamingFavorite && (
        <TextPrompt
          title="Save as favorite"
          label="Favorite name"
          hint="Reuse it in any block as {{name}}: it is expanded into a subquery."
          initialValue={data.title}
          submitLabel="Save"
          onSubmit={(name) => {
            actions().saveBlockAsSnippet(id, name);
            setNamingFavorite(false);
          }}
          onCancel={() => setNamingFavorite(false)}
        />
      )}
    </div>
  );
}

interface BlockErrorProps {
  blockId: string;
  sql: string;
  error: string;
  errorRange: SqlErrorRange | null;
}

/** The engine's message, led by a "Line n" button that selects the faulty
 *  token in the editor when the error could be located. */
function BlockError({ blockId, sql, error, errorRange }: BlockErrorProps) {
  return (
    <pre className="block-error">
      {errorRange && (
        <button
          className="block-error__line nodrag"
          title="Show it in the editor"
          onClick={() => revealInEditor(blockId, errorRange.from, errorRange.to)}
        >
          Line {lineNumberAt(sql, errorRange.from)}
        </button>
      )}
      {error}
    </pre>
  );
}
