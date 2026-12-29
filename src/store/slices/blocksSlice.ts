/**
 * Canvas nodes: SQL blocks, their companion result blocks, and group
 * containers. Everything that adds, edits, moves or removes a node.
 */
import { applyNodeChanges, type NodeChange } from "@xyflow/react";
import { quoteTableName } from "../../domain/sqlFormat";
import { canDrawPlan, explainAnalyzeRefusal, explainStatement } from "../../domain/explainPlan";
import { formatSqlText } from "../../domain/formatSql";
import type { ParameterValue } from "../../domain/queryParameters";
import { TABLE_STATEMENT_LABEL, tableStatementSql, type TableStatement } from "../../domain/tableSql";
import { schemaDumpSql } from "../../domain/schemaDump";
import { newNodePosition, revealWhenDone } from "../../canvas/canvasView";
import { replaceInEditor } from "../../components/editorRegistry";
import { TABLE_NODE_WIDTH, estimatedTableHeight } from "../../domain/schemaDiagram";
import { diagnosticQueries } from "../../domain/diagnostics";
import { arrangeBoxes, type Arrangement } from "../../domain/nodeArrangement";
import { splitScript } from "../../domain/scriptSplit";
import { orderForExecution, rewireFlowLinksForMerge } from "../../domain/links";
import { copyNodes, pasteNodes, type CanvasClipboard } from "../canvasClipboard";
import { recordApplication } from "../../domain/migrationStatus";
import type { MigrationSource } from "../../domain/migrationFiles";
import { migrationRollback } from "../../domain/migrationRollback";
import { showStatementResult } from "../../domain/resultSets";
import { recordsClaudeRun } from "../../domain/claudeRun";
import { holdsRowChanges } from "../../domain/rowChanges";
import { migrationTargetOfBlock } from "../pendingMigrations";
import { ENGINE_LABEL } from "../../domain/connections";
import { countRowEditsIn, pendingChangesText } from "../pendingRowEdits";
import { activeConnection, dialectOfBlock, sqlDialectOf } from "../projectSnapshot";
import type { BlockType, ChartConfig, ResultView, SqlBlockData } from "../../types";
import type { SliceCreator } from "../graftState";
import {
  BLOCK_SIZE,
  DEFAULT_SQL,
  absolutePosition,
  nodeSize,
  type Size,
  GROUP_COLORS,
  GROUP_SIZE,
  NOTE_SIZE,
  noteSizeForText,
  createId,
  createLink,
  createSqlNode,
  displayedResult,
  findClearSpot,
  gridPosition,
  isGroupNode,
  isResultNode,
  isSqlNode,
  isTableNode,
  patchNodeData,
  selectOnly,
  sortGroupsFirst,
  sqlBlocksInReadingOrder,
  type AnyNode,
  type GroupNode,
  type NoteNode,
  type TableNode,
  type SqlNode,
} from "../canvasModel";

type Position = { x: number; y: number };

/** What a new SQL block starts with. */
type NewBlockFields = Pick<SqlBlockData, "title" | "blockType" | "sql" | "databaseId">;

export interface BlocksSlice {
  /** Nodes of the active page (see `pagesSlice`). */
  nodes: AnyNode[];
  /** Block whose editor last had focus: where sidebar clicks insert text. */
  focusedBlockId: string | null;

  onNodesChange: (changes: NodeChange<AnyNode>[]) => void;
  /** Every node added below lands at `position`, or in the middle of the
   *  view, and is selected and on screen right away. Returns its id. */
  addBlock: (blockType: BlockType, position?: Position) => string;
  /** Add a block with prepared SQL (generated scripts, snippets…); returns its id. */
  /** A new block, on the explored database unless `fields` names one (`databaseId`, undefined: the main one). */
  openSqlBlock: (fields: NewBlockFields, position?: Position) => string;
  /** `SELECT * FROM table LIMIT 100`, run immediately. */
  addSelectBlock: (table: string) => void;
  /** A SELECT, INSERT, UPDATE, DELETE or CREATE TABLE template for a schema
   *  table, opened in a new block (not run); returns its id. */
  addTableStatementBlock: (table: string, statement: TableStatement) => string | null;
  /** The whole schema rebuilt as SQL, opened in a script block (not run);
   *  returns its id, or null without a schema. */
  addSchemaDumpBlock: () => string | null;
  updateSql: (id: string, sql: string) => void;
  renameBlock: (id: string, title: string) => void;
  setBlockType: (id: string, blockType: BlockType) => void;
  setBlockTags: (id: string, tags: string[]) => void;
  /** The value of one `:name` parameter of the block's SQL. */
  setParameterValue: (id: string, name: string, value: ParameterValue) => void;
  /** Pretty-print the block's SQL in its database's dialect (undoable in the editor). */
  formatBlockSql: (id: string) => void;
  setResultView: (id: string, view: ResultView) => void;
  /** Show another statement's result set, in the block or result block holding the result. */
  showStatementResult: (id: string, index: number) => void;
  /** Keep the block's displayed result to compare the next runs with
   *  (true), or forget it (false); kept for the session only. */
  setResultBaseline: (id: string, isKept: boolean) => void;
  /** Mark a migration applied to the project's database as it is now (run
   *  by another tool), or forget that it was. */
  setMigrationApplied: (id: string, isApplied: boolean) => void;
  setChartConfig: (id: string, config: ChartConfig) => void;
  /** Route the block's result to a separate, linked result block. */
  setResultInSeparateBlock: (id: string, isSeparate: boolean) => void;
  resizeNode: (id: string, width: number, height: number) => void;
  toggleCollapse: (id: string) => void;
  duplicateBlock: (id: string) => void;
  /** One block per statement, chained by execution links: the block keeps
   *  the first statement and its incoming links, the last new block takes
   *  over its outgoing ones. */
  splitBlockIntoStatements: (id: string) => void;
  /** A draft rollback of the block's SQL in a new script block beside it,
   *  not linked and not run; returns its id, or null when nothing could be
   *  undone from the text. */
  addRollbackBlock: (id: string) => string | null;
  /** Migration blocks in a new zone, one under the other, chained by
   *  execution links in the given order (not run); returns the zone's id. */
  openMigrationZone: (title: string, migrations: MigrationSource[]) => string;
  /** The selected SQL blocks become one script, in run order, in the first
   *  of them; links to the outside follow it. */
  mergeSelectedBlocks: () => void;
  /** Open the block's query plan in a new block beside it and run it.
   *  EXPLAIN only plans: the block's statement is not executed, unless
   *  `isAnalyzed` asks to measure it (PostgreSQL, reads only). */
  explainBlock: (id: string, isAnalyzed?: boolean) => string | null;
  /** Remove nodes with their cascades: a SQL block takes its result block
   *  along, a group releases its children, links to removed nodes vanish. */
  deleteNodes: (ids: string[]) => void;
  setFocusedBlock: (id: string | null) => void;
  /** Nodes copied for pasting on any page or project of the session. */
  canvasClipboard: CanvasClipboard | null;
  /** Copy the selection (its SQL also goes to the system clipboard). */
  copySelection: () => void;
  cutSelection: () => void;
  /** Paste the copied nodes on the active page, selected: with their top-left
   *  corner at `position`, or shifted a bit from where they were copied. */
  pasteClipboard: (position?: Position) => void;
  /** Line up or spread the selected nodes (two or more). */
  arrangeSelectedNodes: (arrangement: Arrangement) => void;
  /** Select this node alone, as a click on it would; an SQL block also becomes the focused one. */
  selectOnlyBlock: (id: string) => void;

  addGroup: (position?: Position) => void;
  /** A zone of ready-made health checks for the project's engine (running
   *  queries, locks, sizes, unused indexes…), not run; returns its id. */
  addDiagnosticsZone: () => string | null;
  /** Draw a table of the database on the page (once: an existing one is shown). */
  addTableNode: (table: string) => string;
  /** A free-text note, to explain the blocks around it; with `text`, sized to show it. */
  addNote: (position?: Position, text?: string) => string;
  updateNoteText: (id: string, text: string) => void;
  renameGroup: (id: string, title: string) => void;
  setGroupColor: (id: string, color: string) => void;
  /** Attach a block to a group (or detach it with `parentId` null). */
  reparentNode: (id: string, parentId: string | null, position: Position) => void;
}

const SELECT_PREVIEW_LIMIT = 100;
const SCHEMA_DUMP_TITLE = "Schema as SQL";

const TABLE_STATEMENT_BLOCK_TYPE: Record<TableStatement, BlockType> = {
  select: "query",
  insert: "script",
  update: "script",
  delete: "script",
  create: "migration",
};
const DUPLICATE_OFFSET = 40;
/** Shift of each successive paste, so copies never hide one another. */
const PASTE_OFFSET = 40;
/** Shift of a zone from one it would hide. */
const ZONE_CASCADE_OFFSET = 40;
/** Vertical space between the blocks a split stacks under the original. */
const SPLIT_BLOCK_GAP = 60;
/** Space between a block and one opened beside it (a plan, a rollback). */
const SIDE_BLOCK_GAP = 60;
/** Taller than a default block: the plan tree needs room under the EXPLAIN text. */
const PLAN_BLOCK_SIZE = { width: BLOCK_SIZE.width, height: 560 };

/** Zones filled at once (diagnostics, imported migrations): blocks in a grid
 *  under the zone header. */
const DIAGNOSTICS_COLUMNS = 2;
/** One column: a migration chain reads top to bottom. */
const MIGRATION_COLUMNS = 1;
const ZONE_GRID_GAP = 40;
const ZONE_HEADER_HEIGHT = 36;

/** Position of the `index`-th block inside a zone grid of `columns` columns. */
function zoneGridOffset(index: number, columns: number): Position {
  const column = index % columns;
  const row = Math.floor(index / columns);
  return {
    x: ZONE_GRID_GAP + column * (BLOCK_SIZE.width + ZONE_GRID_GAP),
    y: ZONE_HEADER_HEIGHT + ZONE_GRID_GAP + row * (BLOCK_SIZE.height + ZONE_GRID_GAP),
  };
}

function zoneGridSize(blockCount: number, columns: number): Size {
  const usedColumns = Math.min(blockCount, columns);
  const rows = Math.ceil(blockCount / columns);
  return {
    width: ZONE_GRID_GAP + usedColumns * (BLOCK_SIZE.width + ZONE_GRID_GAP),
    height: ZONE_HEADER_HEIGHT + ZONE_GRID_GAP + rows * (BLOCK_SIZE.height + ZONE_GRID_GAP),
  };
}

/** Scripts joined into one block must not run into each other. A `;` after
 *  a trailing line comment would be commented out: it goes on its own line. */
function withFinalSemicolon(sql: string): string {
  const trimmed = sql.trimEnd();
  const code = trimmed.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "").trimEnd();
  if (code === "" || code.endsWith(";")) return trimmed;
  const lastLine = trimmed.slice(trimmed.lastIndexOf("\n") + 1);
  return lastLine.includes("--") ? `${trimmed}\n;` : `${trimmed};`;
}

/** How far pasted nodes move from where they were copied. */
function pasteOffset(clipboard: CanvasClipboard, position: Position | undefined, pasteCount: number): Position {
  if (!position) return { x: PASTE_OFFSET * pasteCount, y: PASTE_OFFSET * pasteCount };
  const topLevel = clipboard.nodes.filter((node) => !node.parentId);
  const left = Math.min(...topLevel.map((node) => node.position.x));
  const top = Math.min(...topLevel.map((node) => node.position.y));
  return { x: position.x - left, y: position.y - top };
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Children of a removed group keep their place on the canvas. */
function releaseChildren(nodes: AnyNode[], group: AnyNode): AnyNode[] {
  return nodes.map((node) =>
    node.parentId === group.id
      ? ({
          ...node,
          parentId: undefined,
          position: { x: node.position.x + group.position.x, y: node.position.y + group.position.y },
        } as AnyNode)
      : node,
  );
}

export const createBlocksSlice: SliceCreator<BlocksSlice> = (set, get) => {
  /** The middle of the view; the next grid spot when no canvas is shown. */
  const defaultPosition = (size: Size): Position => newNodePosition(size) ?? gridPosition(get().nodes.length);

  /** Where a new node of `size` goes: `position`, or the middle of the view,
   *  moved down past any node it would cover. */
  const placeNewNode = (position: Position | undefined, size: Size) =>
    findClearSpot(position ?? defaultPosition(size), size, get().nodes);

  /** A zone may surround blocks, but not sit exactly on another zone. */
  const placeNewZone = (position: Position): Position => {
    const isTaken = get().nodes.some(
      (node) => isGroupNode(node) && node.position.x === position.x && node.position.y === position.y,
    );
    if (!isTaken) return position;
    return placeNewZone({ x: position.x + ZONE_CASCADE_OFFSET, y: position.y + ZONE_CASCADE_OFFSET });
  };

  /** A new zone sized to hold `blockFields` as blocks in a grid, and those blocks. */
  const createZoneOfBlocks = (
    title: string,
    blockFields: Pick<SqlBlockData, "title" | "blockType" | "sql">[],
    columns: number,
  ) => {
    const size = zoneGridSize(blockFields.length, columns);
    const groupCount = get().nodes.filter(isGroupNode).length;
    const zone: GroupNode = {
      id: createId("group"),
      type: "group",
      position: placeNewNode(undefined, size),
      width: size.width,
      height: size.height,
      data: {
        title,
        color: GROUP_COLORS[groupCount % GROUP_COLORS.length],
        width: size.width,
        height: size.height,
      },
    };
    const blocks: SqlNode[] = blockFields.map((fields, index) => ({
      ...createSqlNode(zoneGridOffset(index, columns), onActiveDatabase(fields)),
      parentId: zone.id,
    }));
    return { zone, blocks };
  };

  /** New blocks run on the database the explorer shows, unless told otherwise. */
  const onActiveDatabase = (fields: NewBlockFields): NewBlockFields =>
    "databaseId" in fields ? fields : { ...fields, databaseId: get().activeDatabaseId ?? undefined };

  /** What was just added is on screen, and is what the next command
   *  (recentre, delete) acts on. */
  const addSelected = (node: AnyNode, contents: AnyNode[] = []) => {
    set({ nodes: selectOnly(sortGroupsFirst([...get().nodes, node, ...contents]), node.id) });
    revealWhenDone([node.id]);
    return node.id;
  };

  const addSqlNode = (node: SqlNode) => {
    addSelected(node);
    set({ focusedBlockId: node.id });
    return node.id;
  };

  /** Pastes of the current clipboard, each one shifted a bit further. */
  let pasteCount = 0;

  return {
    nodes: [],
    focusedBlockId: null,
    canvasClipboard: null,

    onNodesChange: (changes) => set({ nodes: applyNodeChanges(changes, get().nodes) }),

    addBlock: (blockType, position) => {
      const blockCount = get().nodes.filter(isSqlNode).length;
      return addSqlNode(
        createSqlNode(
          placeNewNode(position, BLOCK_SIZE),
          onActiveDatabase({
            title: `${capitalize(blockType)} ${blockCount + 1}`,
            blockType,
            sql: DEFAULT_SQL[blockType],
          }),
        ),
      );
    },

    openSqlBlock: (fields, position) =>
      addSqlNode(createSqlNode(placeNewNode(position, BLOCK_SIZE), onActiveDatabase(fields))),

    addSelectBlock: (table) => {
      const id = get().openSqlBlock({
        title: table,
        blockType: "query",
        sql: `SELECT * FROM ${quoteTableName(table, sqlDialectOf(get()))} LIMIT ${SELECT_PREVIEW_LIMIT};`,
      });
      void get().runBlock(id);
    },

    addTableStatementBlock: (tableName, statement) => {
      const table = get().dbSchema.find((candidate) => candidate.name === tableName);
      if (!table) return null;
      return get().openSqlBlock({
        title: `${TABLE_STATEMENT_LABEL[statement]} ${tableName}`,
        blockType: TABLE_STATEMENT_BLOCK_TYPE[statement],
        sql: tableStatementSql(table, statement, sqlDialectOf(get())),
      });
    },

    addSchemaDumpBlock: () => {
      const { dbSchema } = get();
      if (dbSchema.length === 0) return null;
      return get().openSqlBlock({
        title: SCHEMA_DUMP_TITLE,
        blockType: "script",
        sql: schemaDumpSql(dbSchema, sqlDialectOf(get()), get().dbEnums),
      });
    },

    updateSql: (id, sql) => set({ nodes: patchNodeData(get().nodes, id, { sql }) }),

    formatBlockSql: (id) => {
      const block = get().nodes.find((node) => node.id === id);
      if (!block || !isSqlNode(block)) return;
      try {
        const formatted = formatSqlText(block.data.sql, dialectOfBlock(get(), block.data));
        if (formatted === block.data.sql) return;
        // Through the editor, so Undo brings the original back; the editor reports the change.
        const isInEditor = replaceInEditor(id, formatted);
        if (!isInEditor) get().updateSql(id, formatted);
      } catch (error) {
        get().notify("error", "Could not format this SQL.", error instanceof Error ? error.message : String(error));
      }
    },

    setResultBaseline: (id, isKept) => {
      const block = get().nodes.find((node) => node.id === id);
      if (!block || !isSqlNode(block)) return;
      const baseline = isKept ? (displayedResult(get().nodes, id)?.result ?? undefined) : undefined;
      set({ nodes: patchNodeData(get().nodes, id, { baseline }) });
    },

    setMigrationApplied: (id, isApplied) => {
      const block = get().nodes.find((node) => node.id === id);
      if (!block || !isSqlNode(block)) return;
      const appliedMigration = isApplied
        ? recordApplication(block.data.sql, migrationTargetOfBlock(get(), block), new Date())
        : undefined;
      set({ nodes: patchNodeData(get().nodes, id, { appliedMigration }) });
    },

    setBlockTags: (id, tags) =>
      // An untagged block keeps no empty list in the project file.
      set({ nodes: patchNodeData(get().nodes, id, { tags: tags.length > 0 ? tags : undefined }) }),

    renameBlock: (id, title) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      let nodes = patchNodeData(get().nodes, id, { title: trimmed });
      const block = nodes.find((node) => node.id === id);
      if (block && isSqlNode(block) && block.data.linkedResultId) {
        nodes = patchNodeData(nodes, block.data.linkedResultId, { sourceTitle: trimmed });
      }
      set({ nodes });
    },

    setParameterValue: (id, name, value) => {
      const block = get().nodes.find((node) => node.id === id);
      if (!block || !isSqlNode(block)) return;
      const parameterValues = { ...block.data.parameterValues, [name]: value };
      set({ nodes: patchNodeData(get().nodes, id, { parameterValues }) });
    },
    setBlockType: (id, blockType) => set({ nodes: patchNodeData(get().nodes, id, { blockType }) }),

    setResultView: (id, view) => set({ nodes: patchNodeData(get().nodes, id, { resultView: view }) }),

    showStatementResult: (id, index) => {
      const holder = get().nodes.find((node) => node.id === id);
      const result = holder && (isSqlNode(holder) || isResultNode(holder)) ? holder.data.result : null;
      if (!result) return;
      set({ nodes: patchNodeData(get().nodes, id, { result: showStatementResult(result, index) }) });
    },

    setChartConfig: (id, config) => set({ nodes: patchNodeData(get().nodes, id, { chartConfig: config }) }),

    setResultInSeparateBlock: (id, isSeparate) =>
      set({ nodes: patchNodeData(get().nodes, id, { emitToBlock: isSeparate }) }),

    resizeNode: (id, width, height) =>
      set({
        // Stored on the node for React Flow and in data for the project file.
        nodes: get().nodes.map((node) =>
          node.id === id
            ? ({ ...node, width, height, data: { ...node.data, width, height } } as AnyNode)
            : node,
        ),
      }),

    toggleCollapse: (id) =>
      set({
        nodes: get().nodes.map((node) => {
          if (node.id !== id || !isSqlNode(node)) return node;
          if (node.data.collapsed) {
            const restoredHeight = node.data.prevHeight;
            return {
              ...node,
              ...(restoredHeight ? { height: restoredHeight } : {}),
              data: { ...node.data, collapsed: false, height: restoredHeight, prevHeight: undefined },
            };
          }
          // Without a height the node shrinks to its header.
          return {
            ...node,
            height: undefined,
            data: { ...node.data, collapsed: true, prevHeight: node.data.height, height: undefined },
          };
        }),
      }),

    addRollbackBlock: (id) => {
      const nodes = get().nodes;
      const source = nodes.find((node) => node.id === id);
      if (!source || !isSqlNode(source)) return null;
      const rollback = migrationRollback(source.data.title, source.data.sql, dialectOfBlock(get(), source.data));
      if (rollback.reversedCount === 0) {
        get().notify(
          "info",
          "Nothing to roll back automatically.",
          "Only created or added objects and renames can be undone from the SQL alone.",
        );
        return null;
      }
      const sourcePosition = absolutePosition(source, nodes);
      const besideSource = { x: sourcePosition.x + nodeSize(source).width + SIDE_BLOCK_GAP, y: sourcePosition.y };
      return get().openSqlBlock(
        {
          title: `Rollback · ${source.data.title}`,
          blockType: "script",
          sql: rollback.sql,
          databaseId: source.data.databaseId,
        },
        findClearSpot(besideSource, BLOCK_SIZE, nodes),
      );
    },

    explainBlock: (id, isAnalyzed = false) => {
      const nodes = get().nodes;
      const source = nodes.find((node) => node.id === id);
      if (!source || !isSqlNode(source)) return null;
      const dialect = dialectOfBlock(get(), source.data);
      const refusal = isAnalyzed ? explainAnalyzeRefusal(source.data.sql, dialect) : null;
      if (refusal) {
        get().notify("info", "Can't measure this plan.", refusal);
        return null;
      }
      const sourcePosition = absolutePosition(source, nodes);
      const besideSource = { x: sourcePosition.x + nodeSize(source).width + SIDE_BLOCK_GAP, y: sourcePosition.y };
      const planId = get().openSqlBlock(
        {
          title: `${isAnalyzed ? "Measured plan" : "Plan"} · ${source.data.title}`,
          blockType: "query",
          sql: explainStatement(source.data.sql, dialect, isAnalyzed),
          databaseId: source.data.databaseId,
        },
        findClearSpot(besideSource, PLAN_BLOCK_SIZE, nodes),
      );
      get().resizeNode(planId, PLAN_BLOCK_SIZE.width, PLAN_BLOCK_SIZE.height);
      if (canDrawPlan(dialect)) get().setResultView(planId, "plan");
      // The plan is read next to its query.
      revealWhenDone([id]);
      void get().runBlock(planId);
      return planId;
    },

    splitBlockIntoStatements: (id) => {
      const block = get().nodes.find((node) => node.id === id);
      if (!block || !isSqlNode(block)) return;
      if (holdsRowChanges(block.data)) {
        get().notify("info", "Row changes can't be split.", "They are applied together or not at all.");
        return;
      }
      if (block.data.claudeRun) {
        get().notify("info", "The record of what Claude ran can't be split.", "Duplicate it first.");
        return;
      }
      const split = splitScript(block.data.sql);
      if (!split.isSplittable) {
        get().notify("info", "This block can't be split.", split.reason);
        return;
      }
      const [firstStatement, ...otherStatements] = split.statements;
      const { height } = nodeSize(block);
      const newBlocks: SqlNode[] = [];
      for (const [index, sql] of otherStatements.entries()) {
        const below = { x: block.position.x, y: block.position.y + (index + 1) * (height + SPLIT_BLOCK_GAP) };
        // Inside a zone, positions are relative to it: stacking is all that fits.
        const position = block.parentId ? below : findClearSpot(below, BLOCK_SIZE, [...get().nodes, ...newBlocks]);
        const fields = {
          title: `${block.data.title} (${index + 2})`,
          blockType: block.data.blockType,
          sql,
          databaseId: block.data.databaseId,
        };
        newBlocks.push({ ...createSqlNode(position, fields), parentId: block.parentId });
      }
      const chain = [block.id, ...newBlocks.map((newBlock) => newBlock.id)];
      const lastBlockId = chain[chain.length - 1];
      // The statements after the first now run last: what ran after the block follows them.
      const edges = get().edges.map((edge) =>
        edge.source === id && edge.data?.kind === "flow"
          ? createLink("flow", lastBlockId, edge.target, edge.data.label, edge.data.condition)
          : edge,
      );
      const chainLinks = chain.slice(1).map((blockId, index) => createLink("flow", chain[index], blockId));
      set({
        nodes: [...patchNodeData(get().nodes, id, { sql: firstStatement }), ...newBlocks],
        edges: [...edges, ...chainLinks],
      });
      revealWhenDone(chain);
    },

    openMigrationZone: (title, migrations) => {
      const blockFields = migrations.map((migration) => ({ ...migration, blockType: "migration" as const }));
      const { zone, blocks } = createZoneOfBlocks(title, blockFields, MIGRATION_COLUMNS);
      const chainLinks = blocks.slice(1).map((block, index) => createLink("flow", blocks[index].id, block.id));
      addSelected(zone, blocks);
      set({ edges: [...get().edges, ...chainLinks] });
      return zone.id;
    },

    mergeSelectedBlocks: () => {
      const { nodes, edges } = get();
      const selectedBlocks = nodes.filter((node): node is SqlNode => node.selected === true && isSqlNode(node));
      const selectedIds = new Set(selectedBlocks.map((node) => node.id));
      if (selectedIds.size < 2) return;
      if (selectedBlocks.some((block) => holdsRowChanges(block.data))) {
        get().notify("info", "Row changes can't be merged.", "Their block is launched on its own, once.");
        return;
      }
      if (selectedBlocks.some((block) => recordsClaudeRun(block.data))) {
        get().notify("info", "The record of what Claude ran can't be merged.", "Duplicate it first.");
        return;
      }
      const databaseIds = new Set(selectedBlocks.map((block) => block.data.databaseId ?? null));
      if (databaseIds.size > 1) {
        get().notify("info", "These blocks run on different databases: they can't be merged.");
        return;
      }
      const readingOrder = sqlBlocksInReadingOrder(nodes)
        .map((block) => block.id)
        .filter((blockId) => selectedIds.has(blockId));
      const flowLinks = edges.flatMap((edge) =>
        edge.data?.kind === "flow"
          ? [{ source: edge.source, target: edge.target, label: edge.data.label, condition: edge.data.condition }]
          : [],
      );
      const [keptId, ...absorbed] = orderForExecution(
        readingOrder,
        flowLinks.map((link) => ({ ...link, kind: "flow" as const })),
      );
      const sqlById = new Map(nodes.filter(isSqlNode).map((block) => [block.id, block.data.sql]));
      const script = [keptId, ...absorbed].map((blockId) => withFinalSemicolon(sqlById.get(blockId)!)).join("\n\n");
      const absorbedIds = new Set(absorbed);
      const rewiredFlowLinks = rewireFlowLinksForMerge(flowLinks, keptId, absorbedIds).map((link) =>
        createLink("flow", link.source, link.target, link.label, link.condition),
      );

      get().deleteNodes(absorbed);
      const otherLinks = get().edges.filter((edge) => edge.data?.kind !== "flow");
      set({
        nodes: patchNodeData(get().nodes, keptId, { sql: script }),
        edges: [...otherLinks, ...rewiredFlowLinks],
      });
      get().selectOnlyBlock(keptId);
    },

    duplicateBlock: (id) => {
      const source = get().nodes.find((node) => node.id === id);
      if (!source || !isSqlNode(source)) return;
      const copy: SqlNode = {
        ...source,
        id: createId("block"),
        position: { x: source.position.x + DUPLICATE_OFFSET, y: source.position.y + DUPLICATE_OFFSET },
        // Explicit sizes, or React Flow would re-measure the copy against its content.
        width: source.width ?? source.data.width ?? BLOCK_SIZE.width,
        ...(source.data.collapsed ? {} : { height: source.height ?? source.data.height ?? BLOCK_SIZE.height }),
        data: {
          ...source.data,
          title: `${source.data.title} (copy)`,
          status: "idle",
          result: null,
          error: null,
          errorRange: null,
          history: [],
          rowEdits: undefined,
          linkedResultId: null,
          appliedMigration: undefined,
          claudeRun: undefined,
        },
      };
      addSqlNode(copy);
    },

    deleteNodes: (ids) => {
      const allNodes = get().nodes;
      const removedIds = new Set(ids);
      for (const node of allNodes) {
        if (removedIds.has(node.id) && isSqlNode(node) && node.data.linkedResultId) {
          removedIds.add(node.data.linkedResultId);
        }
      }

      let nodes = allNodes;
      for (const node of allNodes) {
        if (!removedIds.has(node.id)) continue;
        if (isGroupNode(node)) nodes = releaseChildren(nodes, node);
        if (isResultNode(node) && !removedIds.has(node.data.sourceId)) {
          nodes = patchNodeData(nodes, node.data.sourceId, { linkedResultId: null, emitToBlock: false });
        }
      }

      const lostEditCount = countRowEditsIn(allNodes.filter((node) => removedIds.has(node.id)));
      if (lostEditCount > 0) {
        get().notify("info", `Deleted with ${pendingChangesText(lostEditCount)}.`, "Undo on the canvas brings them back.");
      }

      const focusedBlockId = get().focusedBlockId;
      set({
        nodes: nodes.filter((node) => !removedIds.has(node.id)),
        edges: get().edges.filter((edge) => !removedIds.has(edge.source) && !removedIds.has(edge.target)),
        focusedBlockId: focusedBlockId && removedIds.has(focusedBlockId) ? null : focusedBlockId,
      });
    },

    setFocusedBlock: (id) => set({ focusedBlockId: id }),

    arrangeSelectedNodes: (arrangement) => {
      const nodes = get().nodes;
      const selectedIds = new Set(nodes.filter((node) => node.selected).map((node) => node.id));
      // A node whose zone is selected too already moves with the zone.
      const movable = nodes.filter((node) => selectedIds.has(node.id) && !selectedIds.has(node.parentId ?? ""));
      if (movable.length < 2) return;
      const boxes = movable.map((node) => ({ id: node.id, ...absolutePosition(node, nodes), ...nodeSize(node) }));
      const arranged = arrangeBoxes(boxes, arrangement);
      set({
        nodes: nodes.map((node) => {
          const target = arranged.get(node.id);
          if (!target) return node;
          const parent = nodes.find((candidate) => candidate.id === node.parentId);
          const parentOrigin = parent ? absolutePosition(parent, nodes) : { x: 0, y: 0 };
          return { ...node, position: { x: target.x - parentOrigin.x, y: target.y - parentOrigin.y } };
        }),
      });
    },

    copySelection: () => {
      const { nodes, edges } = get();
      const selectedIds = new Set(nodes.filter((node) => node.selected).map((node) => node.id));
      const clipboard = copyNodes(nodes, edges, selectedIds);
      if (!clipboard) return;
      pasteCount = 0;
      set({ canvasClipboard: clipboard });
      const sqlText = clipboard.nodes
        .filter(isSqlNode)
        .map((block) => block.data.sql)
        .join("\n\n");
      if (sqlText !== "" && navigator.clipboard) {
        navigator.clipboard
          .writeText(sqlText)
          .catch((error) =>
            get().notify("info", "Blocks copied; their SQL could not go to the system clipboard.", String(error)),
          );
      }
    },

    cutSelection: () => {
      get().copySelection();
      const clipboard = get().canvasClipboard;
      if (clipboard) get().deleteNodes(clipboard.nodes.map((node) => node.id));
    },

    pasteClipboard: (position) => {
      const clipboard = get().canvasClipboard;
      if (!clipboard) return;
      pasteCount += 1;
      const pasted = pasteNodes(clipboard, pasteOffset(clipboard, position, pasteCount));
      const deselected = get().nodes.map((node) => (node.selected ? { ...node, selected: false } : node));
      set({
        nodes: sortGroupsFirst([...deselected, ...pasted.nodes]),
        edges: [...get().edges, ...pasted.edges],
      });
      revealWhenDone(pasted.nodes.map((node) => node.id));
    },

    selectOnlyBlock: (id) => {
      const { nodes, focusedBlockId } = get();
      const isSqlBlock = nodes.some((node) => node.id === id && isSqlNode(node));
      set({
        nodes: selectOnly(nodes, id),
        focusedBlockId: isSqlBlock ? id : focusedBlockId,
      });
    },

    addGroup: (position) => {
      const groupCount = get().nodes.filter(isGroupNode).length;
      const group: GroupNode = {
        id: createId("group"),
        type: "group",
        position: placeNewZone(position ?? defaultPosition(GROUP_SIZE)),
        width: GROUP_SIZE.width,
        height: GROUP_SIZE.height,
        data: {
          title: `Group ${groupCount + 1}`,
          color: GROUP_COLORS[groupCount % GROUP_COLORS.length],
          width: GROUP_SIZE.width,
          height: GROUP_SIZE.height,
        },
      };
      addSelected(group);
    },

    addDiagnosticsZone: () => {
      const engine = activeConnection(get())?.engine;
      if (!engine) {
        get().notify("info", "Connect the project to a database first.");
        return null;
      }
      const queries = diagnosticQueries(engine).map((query) => ({ ...query, blockType: "query" as const }));
      const title = `Diagnostics · ${ENGINE_LABEL[engine]}`;
      const { zone, blocks } = createZoneOfBlocks(title, queries, DIAGNOSTICS_COLUMNS);
      return addSelected(zone, blocks);
    },

    addTableNode: (table) => {
      const existing = get().nodes.find((node) => isTableNode(node) && node.data.table === table);
      if (existing) {
        get().selectOnlyBlock(existing.id);
        revealWhenDone([existing.id]);
        return existing.id;
      }
      const tableInfo = get().dbSchema.find((candidate) => candidate.name === table);
      const tableHeight = tableInfo ? estimatedTableHeight(tableInfo) : BLOCK_SIZE.height;
      const tableNode: TableNode = {
        id: createId("table"),
        type: "table",
        position: placeNewNode(undefined, { width: TABLE_NODE_WIDTH, height: tableHeight }),
        width: TABLE_NODE_WIDTH,
        data: { table, width: TABLE_NODE_WIDTH },
      };
      return addSelected(tableNode);
    },

    addNote: (position, text = "") => {
      const size = text ? noteSizeForText(text) : NOTE_SIZE;
      const note: NoteNode = {
        id: createId("note"),
        type: "note",
        position: placeNewNode(position, size),
        width: size.width,
        height: size.height,
        data: { text, width: size.width, height: size.height },
      };
      return addSelected(note);
    },

    updateNoteText: (id, text) => set({ nodes: patchNodeData(get().nodes, id, { text }) }),

    renameGroup: (id, title) => {
      const trimmed = title.trim();
      if (trimmed) set({ nodes: patchNodeData(get().nodes, id, { title: trimmed }) });
    },

    setGroupColor: (id, color) => set({ nodes: patchNodeData(get().nodes, id, { color }) }),

    reparentNode: (id, parentId, position) =>
      set({
        nodes: sortGroupsFirst(
          get().nodes.map((node) =>
            node.id === id ? ({ ...node, parentId: parentId ?? undefined, position } as AnyNode) : node,
          ),
        ),
      }),
  };
};
