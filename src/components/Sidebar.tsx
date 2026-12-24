import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useReactFlow } from "@xyflow/react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  FileCode2,
  KeyRound,
  Layers,
  Link,
  ListTree,
  Network,
  RefreshCw,
  Search,
  SquareFunction,
  Tags,
  SquarePlus,
  Star,
  Table2,
  Trash2,
  Zap,
  ScrollText,
  PencilLine,
  Plus,
  Asterisk,
  Replace,
  Camera,
  ListOrdered,
  RotateCcw,
} from "lucide-react";
import {
  describeIndexKind,
  describeTriggerTiming,
  groupTablesBySchema,
  nameWithinSchema,
  type SchemaGroup,
} from "../domain/schemaTree";
import { useGraftStore, type SqlNode } from "../store/useGraftStore";
import { isSqlNode } from "../store/canvasModel";
import { collectTags } from "../domain/blockTags";
import { activeBlockTag } from "../store/activeBlockTag";
import { confirmDialog } from "../native";
import type { BlockType, ColumnInfo, EnumInfo, IndexInfo, RoutineInfo, SequenceInfo, TableInfo } from "../types";
import { refreshMaterializedViewSql, sequenceRestartSql, sequenceStateSql } from "../domain/postgresObjects";
import { insertIntoEditor } from "./editorRegistry";
import { ContextMenu, type MenuAction } from "./ui/ContextMenu";
import { TABLE_STATEMENT_LABEL, type TableStatement } from "../domain/tableSql";
import { rowEstimateLabel } from "../domain/tableHover";
import { useOpenSchemaDiagram } from "./useOpenSchemaDiagram";
import { useOpenSchemaDump } from "./useOpenSchemaDump";
import { DatabaseSwitcher } from "./DatabaseSwitcher";
import { createEnumSql } from "../domain/schemaDump";
import {
  columnChangeRefusal,
  columnChangeSql,
  dropIndexSql,
  foreignKeyRefusal,
  foreignKeySql,
  indexDropRefusal,
  tableChangeSql,
  type ColumnChange,
  type SchemaChange,
} from "../domain/schemaChangeSql";
import { sqlDialectOf } from "../store/projectSnapshot";

const ICON_SIZE = 13;

function SidebarSection({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(true);
  return (
    <section className={`sidebar-section${isOpen ? " is-open" : ""}`}>
      <header className="sidebar-section__header">
        <button className="sidebar-section__toggle" onClick={() => setOpen(!isOpen)}>
          {isOpen ? <ChevronDown size={ICON_SIZE} /> : <ChevronRight size={ICON_SIZE} />}
          <span>{title}</span>
          {count !== undefined && <span className="sidebar-section__count">{count}</span>}
        </button>
        {action}
      </header>
      {isOpen && <div className="sidebar-section__body">{children}</div>}
    </section>
  );
}

function TableRow({ table, isExpanded, onToggle }: { table: TableInfo; isExpanded: boolean; onToggle: () => void }) {
  const focusedBlockId = useGraftStore((s) => s.focusedBlockId);
  const addSelectBlock = useGraftStore((s) => s.addSelectBlock);
  const foreignKeyColumns = new Set(table.foreign_keys.map((key) => key.column));
  const isView = table.kind === "view";
  const Icon = table.materialized ? Camera : isView ? Eye : Table2;
  const { fitView, screenToFlowPosition } = useReactFlow();

  const { menuPosition, openMenu, closeMenu } = useRowMenu();

  // A new node is measured on the next frame.
  const revealNode = (nodeId: string) =>
    requestAnimationFrame(() => void fitView({ nodes: [{ id: nodeId }], duration: 300, maxZoom: 1.1, padding: 0.6 }));

  const drawOnCanvas = () => {
    const viewportCentre = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    revealNode(useGraftStore.getState().addTableNode(table.name, viewportCentre));
  };

  const openStatement = (statement: TableStatement) => {
    const blockId = useGraftStore.getState().addTableStatementBlock(table.name, statement);
    if (blockId) revealNode(blockId);
  };

  /** Open a schema change as a migration block, for the user to review and run. */
  const openSchemaChange = (change: SchemaChange | null) => {
    if (!change) return;
    revealNode(useGraftStore.getState().openSqlBlock({ ...change, blockType: "migration" }));
  };
  const dialect = () => sqlDialectOf(useGraftStore.getState());

  const tableChangeActions: MenuAction[] = [
    ...(isView
      ? []
      : [
          {
            label: "Add a column…",
            icon: <Plus size={ICON_SIZE} />,
            onClick: () => openSchemaChange(tableChangeSql(table, "addColumn", dialect())),
          },
          {
            label: "Rename…",
            icon: <PencilLine size={ICON_SIZE} />,
            onClick: () => openSchemaChange(tableChangeSql(table, "rename", dialect())),
          },
        ]),
    {
      label: table.materialized ? "Drop materialized view" : isView ? "Drop view" : "Drop table",
      icon: <Trash2 size={ICON_SIZE} />,
      danger: true,
      hint: "Opens the DROP in a migration block: nothing is run",
      onClick: () => openSchemaChange(tableChangeSql(table, "drop", dialect())),
    },
  ];

  const templates: TableStatement[] = isView ? ["select"] : ["select", "insert", "update", "delete", "create"];
  const menuActions: MenuAction[] = [
    { label: "Preview rows", icon: <Eye size={ICON_SIZE} />, onClick: () => addSelectBlock(table.name) },
    ...(isView
      ? [
          {
            label: "Open definition",
            icon: <ScrollText size={ICON_SIZE} />,
            hint: "Its CREATE statement, in a new block, to read or change it",
            onClick: () => openDefinition(nameWithinSchema(table), "view", table.definition ?? ""),
          },
        ]
      : []),
    ...(table.materialized
      ? [
          {
            label: "Refresh",
            icon: <RefreshCw size={ICON_SIZE} />,
            hint: "Recomputes its stored rows; opens the REFRESH in a block to run",
            onClick: () =>
              revealNode(
                useGraftStore.getState().openSqlBlock({ ...refreshMaterializedViewSql(table), blockType: "script" }),
              ),
          },
        ]
      : []),
    { separator: true },
    ...templates.map((statement) => ({
      label: `New ${TABLE_STATEMENT_LABEL[statement]} block`,
      icon: <FileCode2 size={ICON_SIZE} />,
      onClick: () => openStatement(statement),
    })),
    { separator: true },
    {
      label: "Find blocks using it",
      icon: <Search size={ICON_SIZE} />,
      onClick: () => useGraftStore.getState().setPaletteOpen(true, nameWithinSchema(table)),
    },
    { label: "Draw on the canvas", icon: <SquarePlus size={ICON_SIZE} />, onClick: drawOnCanvas },
    { separator: true },
    ...tableChangeActions,
  ];

  return (
    <div className="schema-table">
      <div
        className="schema-table__row"
        onClick={onToggle}
        onDoubleClick={() => addSelectBlock(table.name)}
        onContextMenu={openMenu}
        title={[rowEstimateLabel(table), "Double-click to preview its rows · right-click for SQL templates and changes"]
          .filter(Boolean)
          .join(" · ")}
      >
        {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Icon size={ICON_SIZE} className="schema-table__icon" />
        <span className="schema-table__name">{nameWithinSchema(table)}</span>
        <span className="schema-table__count">{table.columns.length}</span>
        <button
          className="icon-button icon-button--xs schema-table__action"
          title="Draw on the canvas, linked to the blocks using it"
          onClick={(event) => {
            event.stopPropagation();
            drawOnCanvas();
          }}
        >
          <SquarePlus size={11} />
        </button>
      </div>
      {isExpanded && (
        <ul className="schema-columns">
          {table.columns.map((column) => (
            <ColumnRow
              key={column.name}
              table={table}
              column={column}
              isForeignKey={foreignKeyColumns.has(column.name)}
              focusedBlockId={focusedBlockId}
              onSchemaChange={openSchemaChange}
            />
          ))}
          {table.indexes?.map((index) => (
            <IndexRow key={index.name} table={table} index={index} onSchemaChange={openSchemaChange} />
          ))}
          {table.triggers?.map((trigger) => (
            <li
              key={trigger.name}
              className="schema-column schema-trigger"
              title={`${trigger.name}: double-click to open its definition in a new block`}
              onDoubleClick={() => openDefinition(trigger.name, "trigger", trigger.definition)}
            >
              <span className="schema-column__marker">
                <Zap size={11} />
              </span>
              <span className="schema-column__name">{trigger.name}</span>
              <span className="schema-column__type">{describeTriggerTiming(trigger).toLowerCase()}</span>
            </li>
          ))}
        </ul>
      )}
      {menuPosition && <ContextMenu {...menuPosition} actions={menuActions} onClose={closeMenu} />}
    </div>
  );
}

/** Right-click position of a row's context menu, or null while closed. */
function useRowMenu() {
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const openMenu = (event: MouseEvent) => {
    event.preventDefault();
    setMenuPosition({ x: event.clientX, y: event.clientY });
  };
  return { menuPosition, openMenu, closeMenu: () => setMenuPosition(null) };
}

const COLUMN_CHANGE_LABEL: Record<ColumnChange, (column: ColumnInfo) => string> = {
  index: () => "Add an index on it",
  rename: () => "Rename…",
  changeType: () => "Change type…",
  toggleRequired: (column) => (column.notnull ? "Make optional (allow NULL)" : "Make required (NOT NULL)"),
  drop: () => "Drop column",
};
const COLUMN_CHANGE_ICON: Record<ColumnChange, ReactNode> = {
  index: <ListTree size={ICON_SIZE} />,
  rename: <PencilLine size={ICON_SIZE} />,
  changeType: <Replace size={ICON_SIZE} />,
  toggleRequired: <Asterisk size={ICON_SIZE} />,
  drop: <Trash2 size={ICON_SIZE} />,
};
/** Listed after the index and foreign key entries. */
const EDITING_COLUMN_CHANGES: ColumnChange[] = ["rename", "changeType", "toggleRequired", "drop"];
const SCHEMA_CHANGE_HINT = "Opens a migration block to review: nothing is run";

interface ColumnRowProps {
  table: TableInfo;
  column: ColumnInfo;
  isForeignKey: boolean;
  focusedBlockId: string | null;
  onSchemaChange: (change: SchemaChange | null) => void;
}

function ColumnRow({ table, column, isForeignKey, focusedBlockId, onSchemaChange }: ColumnRowProps) {
  const { menuPosition, openMenu, closeMenu } = useRowMenu();
  const isView = table.kind === "view";

  const foreignKeyAction = (): MenuAction => {
    const { dbSchema } = useGraftStore.getState();
    const dialect = sqlDialectOf(useGraftStore.getState());
    const refusal = foreignKeyRefusal(table, column, dialect);
    return {
      label: "Add a foreign key",
      icon: <Link size={ICON_SIZE} />,
      hint: refusal ?? "Points it at the table its name suggests; opens a migration block to review",
      disabled: refusal !== null,
      onClick: () => onSchemaChange(foreignKeySql(table, column, dbSchema, dialect)),
    };
  };

  const columnChangeAction = (change: ColumnChange): MenuAction => {
    const dialect = sqlDialectOf(useGraftStore.getState());
    const refusal = columnChangeRefusal(change, dialect);
    return {
      label: COLUMN_CHANGE_LABEL[change](column),
      icon: COLUMN_CHANGE_ICON[change],
      hint: refusal ?? SCHEMA_CHANGE_HINT,
      disabled: refusal !== null,
      danger: change === "drop",
      onClick: () => onSchemaChange(columnChangeSql(table, column, change, dialect)),
    };
  };

  const changeActions = (): MenuAction[] => [
    columnChangeAction("index"),
    foreignKeyAction(),
    ...EDITING_COLUMN_CHANGES.map(columnChangeAction),
  ];

  return (
    <li
      className="schema-column"
      title={
        focusedBlockId ? `Double-click to insert ${table.name}.${column.name} in the focused block` : column.data_type
      }
      onDoubleClick={() => focusedBlockId && insertIntoEditor(focusedBlockId, `${table.name}.${column.name}`)}
      onContextMenu={isView ? undefined : openMenu}
    >
      <span className="schema-column__marker">
        {column.pk ? (
          <KeyRound size={11} className="is-key" />
        ) : isForeignKey ? (
          <Link size={11} className="is-foreign" />
        ) : null}
      </span>
      <span className="schema-column__name">{column.name}</span>
      <span className="schema-column__type">{column.data_type.toLowerCase()}</span>
      {menuPosition && <ContextMenu {...menuPosition} actions={changeActions()} onClose={closeMenu} />}
    </li>
  );
}

interface IndexRowProps {
  table: TableInfo;
  index: IndexInfo;
  onSchemaChange: (change: SchemaChange | null) => void;
}

function IndexRow({ table, index, onSchemaChange }: IndexRowProps) {
  const { menuPosition, openMenu, closeMenu } = useRowMenu();
  const refusal = indexDropRefusal(index);
  const dropAction: MenuAction = {
    label: "Drop index",
    icon: <Trash2 size={ICON_SIZE} />,
    hint: refusal ?? SCHEMA_CHANGE_HINT,
    disabled: refusal !== null,
    danger: true,
    onClick: () => onSchemaChange(dropIndexSql(table, index, sqlDialectOf(useGraftStore.getState()))),
  };
  return (
    <li
      className="schema-column schema-index"
      title={`${index.name} (${describeIndexKind(index)})`}
      onContextMenu={openMenu}
    >
      <span className="schema-column__marker">
        <ListTree size={11} />
      </span>
      <span className="schema-column__name">{index.columns.join(", ")}</span>
      <span className="schema-column__type">{describeIndexKind(index)}</span>
      {menuPosition && <ContextMenu {...menuPosition} actions={[dropAction]} onClose={closeMenu} />}
    </li>
  );
}

/** Open a view's, trigger's or routine's `CREATE` statement as a new block, ready
 *  to be edited and run again. */
function openDefinition(title: string, blockType: BlockType, definition: string) {
  const store = useGraftStore.getState();
  if (!definition) {
    store.notify("info", `The database does not let you read the definition of ${title}.`);
    return;
  }
  store.openSqlBlock({ title, blockType, sql: definition });
}

function RoutineRow({ routine }: { routine: RoutineInfo }) {
  return (
    <div
      className="sidebar-item schema-routine"
      title={`${routine.name}(${routine.arguments}): double-click to open its definition in a new block`}
      onDoubleClick={() => openDefinition(routine.name, "procedure", routine.definition)}
    >
      <SquareFunction size={12} className="sidebar-item__icon schema-routine__icon" />
      <span className="sidebar-item__name">
        {routine.name}
        <span className="schema-routine__arguments">({routine.arguments})</span>
      </span>
      <span className="schema-table__count">{routine.kind}</span>
    </div>
  );
}

function EnumRow({ enumType }: { enumType: EnumInfo }) {
  const labels = enumType.values.join(", ");
  return (
    <div
      className="sidebar-item schema-routine"
      title={`${enumType.name}: ${labels}. Double-click to open its CREATE TYPE in a new block`}
      onDoubleClick={() => openDefinition(enumType.name, "migration", createEnumSql(enumType))}
    >
      <Tags size={12} className="sidebar-item__icon schema-routine__icon" />
      <span className="sidebar-item__name">
        {enumType.name}
        <span className="schema-routine__arguments"> {labels}</span>
      </span>
      <span className="schema-table__count">{enumType.values.length}</span>
    </div>
  );
}

function SequenceRow({ sequence }: { sequence: SequenceInfo }) {
  const { menuPosition, openMenu, closeMenu } = useRowMenu();
  const openStateBlock = () =>
    useGraftStore.getState().openSqlBlock({ ...sequenceStateSql(sequence), blockType: "query" });
  const menuActions: MenuAction[] = [
    { label: "Show its state", icon: <Eye size={ICON_SIZE} />, onClick: openStateBlock },
    {
      label: sequence.owned_by ? "Resync with its column" : "Restart…",
      icon: <RotateCcw size={ICON_SIZE} />,
      hint: sequence.owned_by
        ? `Sets the next value past the highest ${sequence.owned_by}; opens a block to review`
        : "Opens ALTER SEQUENCE … RESTART in a block to review",
      onClick: () => useGraftStore.getState().openSqlBlock({ ...sequenceRestartSql(sequence), blockType: "script" }),
    },
  ];
  const detail = sequence.owned_by ?? (sequence.increment === 1 ? "" : `by ${sequence.increment}`);
  return (
    <div
      className="sidebar-item schema-routine"
      title={`${sequence.name}${sequence.owned_by ? `, feeds ${sequence.owned_by}` : ""}. Double-click to see its state · right-click for more`}
      onDoubleClick={openStateBlock}
      onContextMenu={openMenu}
    >
      <ListOrdered size={12} className="sidebar-item__icon schema-routine__icon" />
      <span className="sidebar-item__name">
        {sequence.name}
        <span className="schema-routine__arguments"> {detail}</span>
      </span>
      <span className="schema-table__count">{sequence.data_type}</span>
      {menuPosition && <ContextMenu {...menuPosition} actions={menuActions} onClose={closeMenu} />}
    </div>
  );
}

function SchemaHeader({ group, isOpen, onToggle }: { group: SchemaGroup; isOpen: boolean; onToggle: () => void }) {
  return (
    <div
      className="schema-table__row schema-group"
      onClick={onToggle}
      title={group.isOnSearchPath ? "On the search_path: tables are written without the schema" : undefined}
    >
      {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      <Layers size={ICON_SIZE} className="schema-group__icon" />
      <span className="schema-table__name">{group.schema}</span>
      <span className="schema-table__count">{group.tables.length}</span>
    </div>
  );
}

/** Left panel: database schema, favorites, and the blocks of the page. */
export function Sidebar() {
  const dbSchema = useGraftStore((s) => s.dbSchema);
  const dbRoutines = useGraftStore((s) => s.dbRoutines);
  const dbEnums = useGraftStore((s) => s.dbEnums);
  const dbSequences = useGraftStore((s) => s.dbSequences);
  const dbStatus = useGraftStore((s) => s.dbStatus);
  const snippets = useGraftStore((s) => s.snippets);
  const focusedBlockId = useGraftStore((s) => s.focusedBlockId);
  const nodes = useGraftStore((s) => s.nodes);
  const actions = useGraftStore.getState;
  const { fitView } = useReactFlow();

  const [query, setQuery] = useState("");
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [openSchemas, setOpenSchemas] = useState<Record<string, boolean>>({});
  const blocks = useMemo(() => nodes.filter(isSqlNode), [nodes]);
  const openSchemaDiagram = useOpenSchemaDiagram();
  const openSchemaDump = useOpenSchemaDump();
  const activeTag = useGraftStore(activeBlockTag);
  const pageTags = useMemo(() => collectTags(blocks.map((block) => block.data)), [blocks]);
  const visibleBlocks = activeTag ? blocks.filter((block) => block.data.tags?.includes(activeTag)) : blocks;

  const normalizedQuery = query.trim().toLowerCase();
  const visibleTables = useMemo(
    () =>
      dbSchema.filter(
        (table) =>
          !normalizedQuery ||
          table.name.toLowerCase().includes(normalizedQuery) ||
          table.columns.some((column) => column.name.toLowerCase().includes(normalizedQuery)),
      ),
    [dbSchema, normalizedQuery],
  );
  const schemaGroups = useMemo(() => groupTablesBySchema(visibleTables), [visibleTables]);
  const visibleRoutines = useMemo(
    () => dbRoutines.filter((routine) => !normalizedQuery || routine.name.toLowerCase().includes(normalizedQuery)),
    [dbRoutines, normalizedQuery],
  );
  const visibleSequences = useMemo(
    () => dbSequences.filter((sequence) => !normalizedQuery || sequence.name.toLowerCase().includes(normalizedQuery)),
    [dbSequences, normalizedQuery],
  );
  const visibleEnums = useMemo(
    () => dbEnums.filter((enumType) => !normalizedQuery || enumType.name.toLowerCase().includes(normalizedQuery)),
    [dbEnums, normalizedQuery],
  );
  // A single schema (or none, on SQLite and MySQL) needs no header.
  const hasSchemaHeaders = schemaGroups.length > 1;
  const isSchemaOpen = (group: SchemaGroup) =>
    normalizedQuery !== "" || (openSchemas[group.schema ?? ""] ?? group.isOnSearchPath);
  const isTableExpanded = (table: TableInfo) =>
    expandedTables[table.name] ??
    (normalizedQuery !== "" && table.columns.some((column) => column.name.toLowerCase().includes(normalizedQuery)));

  const focusBlock = (block: SqlNode) => {
    actions().setFocusedBlock(block.id);
    void fitView({ nodes: [{ id: block.id }], duration: 300, maxZoom: 1.1, padding: 0.4 });
  };

  const removeSnippet = async (id: string, name: string) => {
    const isConfirmed = await confirmDialog("Remove favorite", `Remove the favorite {{${name}}}?`, "Remove");
    if (isConfirmed) actions().deleteSnippet(id);
  };

  return (
    <aside className="sidebar">
      <DatabaseSwitcher />
      <div className="sidebar__search">
        <Search size={ICON_SIZE} />
        <input
          placeholder="Filter tables, columns & routines"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className="sidebar__scroll">
        <SidebarSection
          title="Schema"
          count={dbSchema.length}
          action={
            <>
              <button
                className="icon-button icon-button--xs"
                title="Draw every table and its foreign keys on a new page"
                disabled={dbSchema.length === 0}
                onClick={openSchemaDiagram}
              >
                <Network size={12} />
              </button>
              <button
                className="icon-button icon-button--xs"
                title="Open the whole schema as SQL in a new block"
                disabled={dbSchema.length === 0}
                onClick={openSchemaDump}
              >
                <FileCode2 size={12} />
              </button>
              <button
                className="icon-button icon-button--xs"
                title="Refresh schema"
                disabled={dbStatus === "none"}
                onClick={() => void actions().refreshSchema()}
              >
                <RefreshCw size={12} />
              </button>
            </>
          }
        >
          {dbStatus === "none" && <p className="sidebar__empty">No database linked.</p>}
          {dbStatus === "missing" && <p className="sidebar__empty is-warning">Database file not found.</p>}
          {dbStatus === "ok" && dbSchema.length === 0 && (
            <p className="sidebar__empty">Empty database. Run a migration to create tables.</p>
          )}
          {dbSchema.length > 0 && visibleTables.length === 0 && (
            <p className="sidebar__empty">No match for “{query}”.</p>
          )}
          {schemaGroups.map((group) => (
            <div key={group.schema ?? ""}>
              {hasSchemaHeaders && (
                <SchemaHeader
                  group={group}
                  isOpen={isSchemaOpen(group)}
                  onToggle={() =>
                    setOpenSchemas((current) => ({ ...current, [group.schema ?? ""]: !isSchemaOpen(group) }))
                  }
                />
              )}
              {(!hasSchemaHeaders || isSchemaOpen(group)) && (
                <div className={hasSchemaHeaders ? "schema-group__tables" : undefined}>
                  {group.tables.map((table) => (
                    <TableRow
                      key={table.name}
                      table={table}
                      isExpanded={isTableExpanded(table)}
                      onToggle={() =>
                        setExpandedTables((current) => ({ ...current, [table.name]: !isTableExpanded(table) }))
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          ))}
        </SidebarSection>

        {dbRoutines.length > 0 && (
          <SidebarSection title="Routines" count={dbRoutines.length}>
            {visibleRoutines.length === 0 && <p className="sidebar__empty">No match for “{query}”.</p>}
            {visibleRoutines.map((routine) => (
              <RoutineRow key={`${routine.name}(${routine.arguments})`} routine={routine} />
            ))}
          </SidebarSection>
        )}

        {dbEnums.length > 0 && (
          <SidebarSection title="Types" count={dbEnums.length}>
            {visibleEnums.length === 0 && <p className="sidebar__empty">No match for “{query}”.</p>}
            {visibleEnums.map((enumType) => (
              <EnumRow key={enumType.name} enumType={enumType} />
            ))}
          </SidebarSection>
        )}

        {dbSequences.length > 0 && (
          <SidebarSection title="Sequences" count={dbSequences.length}>
            {visibleSequences.length === 0 && <p className="sidebar__empty">No match for “{query}”.</p>}
            {visibleSequences.map((sequence) => (
              <SequenceRow key={sequence.name} sequence={sequence} />
            ))}
          </SidebarSection>
        )}

        <SidebarSection title="Favorites" count={snippets.length}>
          {snippets.length === 0 && (
            <p className="sidebar__empty">Block menu → “Save as favorite” to reuse SQL as {"{{name}}"}.</p>
          )}
          {snippets.map((snippet) => (
            <div
              key={snippet.id}
              className="sidebar-item"
              title={focusedBlockId ? "Double-click to insert the reference" : "Double-click to open as a block"}
              onDoubleClick={() =>
                focusedBlockId
                  ? actions().insertSnippetReference(snippet.id)
                  : actions().addBlockFromSnippet(snippet.id)
              }
            >
              <Star size={12} className="sidebar-item__icon is-favorite" />
              <span className="sidebar-item__name">{`{{${snippet.name}}}`}</span>
              <button
                className="icon-button icon-button--xs sidebar-item__action"
                title="Remove favorite"
                onClick={() => void removeSnippet(snippet.id, snippet.name)}
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </SidebarSection>

        <SidebarSection title="Blocks" count={visibleBlocks.length}>
          {blocks.length === 0 && <p className="sidebar__empty">No blocks on this page.</p>}
          {pageTags.length > 0 && (
            <div className="sidebar-tags">
              {pageTags.map((tag) => (
                <button
                  key={tag}
                  className={`tag-chip${tag === activeTag ? " is-active" : ""}`}
                  title={tag === activeTag ? "Show every block" : `Show only the blocks tagged #${tag}`}
                  onClick={() => actions().filterBlocksByTag(tag === activeTag ? null : tag)}
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}
          {visibleBlocks.map((block) => (
            <button
              key={block.id}
              className={`sidebar-item${focusedBlockId === block.id ? " is-active" : ""}`}
              title="Show on the canvas"
              onClick={() => focusBlock(block)}
            >
              <span className={`type-dot type-dot--${block.data.blockType}`} />
              <span className="sidebar-item__name">{block.data.title}</span>
              <span className={`status-dot status-dot--${block.data.status}`} />
            </button>
          ))}
        </SidebarSection>
      </div>
    </aside>
  );
}
