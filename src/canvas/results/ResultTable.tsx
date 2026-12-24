import { memo, useEffect, useMemo, useState } from "react";
import type { ChartConfig, DbSchema, QueryResult, ResultView } from "../../types";
import type { DbEngine } from "../../domain/connections";
import { quoteIdent, quoteTableName, sqlEquals, sqlLiteral } from "../../domain/sqlFormat";
import { dialectOfBlock, isOnActiveDatabase } from "../../store/projectSnapshot";
import { useGraftStore } from "../../store/useGraftStore";
import { ContextMenu, type MenuAction } from "../../components/ui/ContextMenu";
import { ChartView } from "./ChartView";
import { JsonTreeView } from "./JsonTreeView";
import { PlanView } from "./PlanView";
import { usePlan } from "./usePlan";
import { copyToClipboard as copy } from "./clipboard";
import { CellValueModal } from "./CellValueModal";
import { RowRecordModal } from "./RowRecordModal";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import {
  filterRows,
  nextSort,
  sortRows,
  type RowSort,
} from "../../domain/resultRows";
import { diffResults, summarizeDiff, type ResultDiff } from "../../domain/resultDiff";
import { sessionIdColumns, sessionIdOf, stopSessionSql } from "../../domain/sessionControl";
import {
  buildNestedGroups,
  detectNestedShape,
  rowAsJson,
  rowToObject,
  uniqueKey,
  type Cell,
  type NestedGroup,
  type NestedShape,
} from "../../domain/resultShape";
import {
  deleteRowSql,
  duplicateRowSql,
  editedCellValue,
  isKeyColumn,
  resolveRowTarget,
  rowKeyCondition,
  selectRowSql,
  updateCellSql,
  type RowTarget,
  type RowTargetResult,
} from "../../domain/rowSql";

const NO_TABLES: DbSchema = [];

interface ResultTableProps {
  result: QueryResult;
  view: ResultView;
  /** Chart-view config (persisted on the block); undefined until first shown. */
  chartConfig?: ChartConfig;
  /** Called when the user edits the chart config from the chart view. */
  onChartConfigChange?: (config: ChartConfig) => void;
  /** A kept earlier result: the table marks what changed since. */
  baseline?: QueryResult;
  /** The project database the result came from; absent: the main one. SQL
   *  generated from its rows targets that database. */
  databaseId?: string;
}

/** How a displayed row differs from the baseline. */
interface RowChange {
  isAdded: boolean;
  /** Previous value of each changed cell, by column index. */
  previousValues?: Map<number, Cell>;
}

/** Changes by row object, so they survive sorting and filtering. */
function changesByRow(diff: ResultDiff | null, rows: Cell[][]): Map<Cell[], RowChange> {
  const changes = new Map<Cell[], RowChange>();
  if (!diff) return changes;
  for (const index of diff.addedRowIndexes) changes.set(rows[index], { isAdded: true });
  for (const [index, previousValues] of diff.changedCellsByRow) changes.set(rows[index], { isAdded: false, previousValues });
  return changes;
}

interface RowCtx {
  rowIndex: number;
  row: Cell[];
  columns: string[];
}

interface CellCtx extends RowCtx {
  col: string;
  colIndex: number;
  value: Cell;
}

/** What the context-menu actions need beyond the clicked cell/row. */
interface ActionEnv {
  /** Dialect of the project database, for the SQL the actions generate. */
  dialect: DbEngine;
  /** Table the result's rows can be written back to (or why not). */
  target: RowTargetResult;
  /** Open generated SQL in a new block. */
  openSql: (title: string, sql: string) => void;
  /** Turn the cell into a field; submitting it opens the UPDATE in a new block. */
  editCell: (ctx: CellCtx) => void;
  /** Show the whole value in a dialog. */
  viewCell: (ctx: CellCtx) => void;
  /** Show the row as a record, a line per column. */
  viewRow: (ctx: RowCtx) => void;
}

/** The result cell being edited, by its place in the displayed rows. */
interface EditedCell {
  rowIndex: number;
  colIndex: number;
}

/** Default rows (or JSON items) shown per page. */
const DEFAULT_PAGE_SIZE = 100;
type PageSize = number | "all";
const PAGE_SIZES: PageSize[] = [50, 100, 500, "all"];
/** Removed rows listed under the table; the summary still counts them all. */
const MAX_REMOVED_ROWS_SHOWN = 50;
/** Below this many rows a filter field is clutter: everything is visible. */
const FILTER_MIN_ROWS = 10;

export const ResultTable = memo(function ResultTable({
  result,
  view,
  chartConfig,
  onChartConfigChange,
  baseline,
  databaseId,
}: ResultTableProps) {
  const [menu, setMenu] = useState<
    | { x: number; y: number; actions: MenuAction[] }
    | null
  >(null);

  // Keys can only be found in the explorer's structure when it shows the result's database.
  const dbSchema = useGraftStore((s) => (isOnActiveDatabase(s, { databaseId }) ? s.dbSchema : NO_TABLES));
  const openSqlBlock = useGraftStore((s) => s.openSqlBlock);
  const dialect = useGraftStore((s) => dialectOfBlock(s, { databaseId }));
  const target = useMemo(
    () => resolveRowTarget(result.columns, dbSchema, dialect),
    [result.columns, dbSchema, dialect],
  );
  const diff = useMemo(
    () => (baseline ? diffResults(baseline, result, target.ok ? target.target.keyIndexes : []) : null),
    [baseline, result, target],
  );
  const rowChanges = useMemo(() => changesByRow(diff, result.rows), [diff, result.rows]);

  const [editedCell, setEditedCell] = useState<CellCtx | null>(null);
  const [viewedCell, setViewedCell] = useState<CellCtx | null>(null);
  const [viewedRowIndex, setViewedRowIndex] = useState<number | null>(null);
  const env: ActionEnv = {
    dialect,
    target,
    openSql: (title, sql) => openSqlBlock({ title, sql, blockType: "script", databaseId }),
    editCell: setEditedCell,
    viewCell: setViewedCell,
    viewRow: (ctx) => setViewedRowIndex(ctx.rowIndex),
  };

  const submitCellEdit = (text: string) => {
    if (!editedCell || !target.ok) return;
    const { row, columns, colIndex, col, value } = editedCell;
    setEditedCell(null);
    const sql = updateCellSql(target.target, row, columns, colIndex, editedCellValue(text, value));
    env.openSql(`Edit ${col} — ${target.target.table}`, sql);
  };

  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<RowSort | null>(null);
  const [filterText, setFilterText] = useState("");

  // Another query's columns make the sort and filter meaningless.
  const columnsKey = result.columns.join("\u0000");
  useEffect(() => {
    setSort(null);
    setFilterText("");
    setEditedCell(null);
  }, [columnsKey]);

  // Detect + group once per result. This keeps row *references* only — no
  // per-cell objects — so a 50k-row join stays cheap.
  const nested = useMemo(() => {
    if (view !== "json") return null;
    const shape = detectNestedShape(result);
    if (!shape) return null;
    return { shape, groups: buildNestedGroups(result, shape) };
  }, [result, view]);

  const plan = usePlan(result, databaseId);
  const isPlan = view === "plan" && plan !== null;
  const isChart = view === "chart";
  const isJson = view === "json";
  const isTable = !isPlan && !isChart && !isJson;
  const tableRows = useMemo(
    () => (isTable ? sortRows(filterRows(result.rows, filterText), sort) : result.rows),
    [isTable, result.rows, filterText, sort],
  );
  const total = isChart
    ? 0
    : isJson && nested
    ? nested.groups.length
    : tableRows.length;

  // Reset to the first page whenever the data, the view, or the page size
  // changes (each can change what "page 0" means).
  useEffect(() => {
    setPage(0);
  }, [result, view, pageSize, filterText, sort]);

  const size = pageSize === "all" ? Math.max(total, 1) : pageSize;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const clampedPage = Math.min(page, pageCount - 1);
  const start = clampedPage * size;
  const end = Math.min(start + size, total);

  const openCellMenu = (e: React.MouseEvent, ctx: CellCtx) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, actions: cellActions(ctx, env) });
  };

  const openRowMenu = (e: React.MouseEvent, ctx: RowCtx) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, actions: rowActions(ctx, env) });
  };

  const pagedFlat: QueryResult = useMemo(
    () => ({ ...result, rows: tableRows.slice(start, end) }),
    [result, tableRows, start, end],
  );

  // Materialize objects ONLY for the visible page — never the whole result.
  const pagedJson = useMemo(() => {
    if (!isJson) return null;
    const cols = result.columns;
    if (nested) {
      return nested.groups
        .slice(start, end)
        .map((g) => groupToObject(g, nested.shape, cols));
    }
    return result.rows.slice(start, end).map((row) => rowToObject(row, cols));
  }, [isJson, nested, result, start, end]);

  const body = (() => {
    if (isPlan) return <PlanView plan={plan} />;
    if (isChart) {
      return (
        <ChartView
          result={result}
          config={chartConfig}
          onChange={onChartConfigChange}
        />
      );
    }
    if (isJson) {
      return <JsonTreeView items={pagedJson ?? []} />;
    }
    return (
      <TableView
        result={pagedFlat}
        rowOffset={start}
        sort={sort}
        onSortColumn={(columnIndex) => setSort((current) => nextSort(current, columnIndex))}
        onCellContextMenu={openCellMenu}
        onRowContextMenu={openRowMenu}
        rowChanges={rowChanges}
        removedRows={diff && clampedPage === pageCount - 1 ? diff.removedRows : []}
        editedCell={editedCell}
        onSubmitCellEdit={submitCellEdit}
        onCancelCellEdit={() => setEditedCell(null)}
      />
    );
  })();

  // Show the pager once there's more than a default page worth of data, or
  // whenever the chosen page size splits the result (a smaller size picked on
  // a previous, larger result must not hide rows). Never in chart view, which
  // plots the whole result.
  const showPager = !isChart && !isPlan && (total > DEFAULT_PAGE_SIZE || pageCount > 1);

  return (
    <div className="result-view">
      {isTable && result.rows.length >= FILTER_MIN_ROWS && (
        <label className="result-filter nodrag">
          <Search size={12} />
          <input
            className="result-filter__input"
            placeholder="Filter rows…"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            onKeyDown={(event) => event.key === "Escape" && setFilterText("")}
          />
          {filterText && (
            <span className="text-muted">
              {tableRows.length} / {result.rows.length}
            </span>
          )}
        </label>
      )}
      {isTable && baseline && <BaselineSummary diff={diff} isTruncated={Boolean(result.truncated || baseline.truncated)} />}
      {/* The scrolling area is INSIDE this column, so the pager below is a
          plain flex sibling that can never drift over the content. */}
      <div className="result-view__body">{body}</div>
      {showPager && (
        <div className="result-pager nodrag">
          <button
            className="chip-button result-pager__btn"
            disabled={clampedPage <= 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            title="Previous page"
          >
            ‹
          </button>
          <span className="result-pager__range">
            {total === 0 ? "0" : `${start + 1}–${end}`}{" "}
            <span className="text-muted">/ {total}</span>
          </span>
          <button
            className="chip-button result-pager__btn"
            disabled={clampedPage >= pageCount - 1}
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            title="Next page"
          >
            ›
          </button>
          <select
            className="result-pager__size"
            value={String(pageSize)}
            onChange={(e) => {
              const v = e.target.value;
              setPageSize(v === "all" ? "all" : Number(v));
            }}
            title="Items per page"
          >
            {PAGE_SIZES.map((s) => (
              <option key={String(s)} value={String(s)}>
                {s === "all" ? "All" : s}
              </option>
            ))}
          </select>
          <span className="text-muted result-pager__unit">
            {isJson ? "items" : "rows"}/page
          </span>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          actions={menu.actions}
          onClose={() => setMenu(null)}
        />
      )}
      {viewedCell && (
        <CellValueModal column={viewedCell.col} value={viewedCell.value} onClose={() => setViewedCell(null)} />
      )}
      {viewedRowIndex !== null && (
        <RowRecordModal
          columns={result.columns}
          rows={tableRows}
          initialIndex={viewedRowIndex}
          onClose={() => setViewedRowIndex(null)}
        />
      )}
    </div>
  );
});

// ============================================================================
// Table view
// ============================================================================
function TableView({
  result,
  rowOffset,
  sort,
  onSortColumn,
  onCellContextMenu,
  onRowContextMenu,
  rowChanges,
  removedRows,
  editedCell,
  onSubmitCellEdit,
  onCancelCellEdit,
}: {
  result: QueryResult;
  rowOffset: number;
  sort: RowSort | null;
  onSortColumn: (columnIndex: number) => void;
  onCellContextMenu: (e: React.MouseEvent, ctx: CellCtx) => void;
  onRowContextMenu: (e: React.MouseEvent, ctx: RowCtx) => void;
  rowChanges: Map<Cell[], RowChange>;
  removedRows: Cell[][];
  editedCell: EditedCell | null;
  onSubmitCellEdit: (text: string) => void;
  onCancelCellEdit: () => void;
}) {
  return (
    <table className="result-table">
      <thead>
        <tr>
          <th className="result-table__rownum">#</th>
          {result.columns.map((col, j) => (
            // Index key: column names may repeat (`SELECT a.id, b.id`).
            <th
              key={j}
              className="result-table__sortable nodrag"
              title="Sort by this column (click again to reverse, then to clear)"
              aria-sort={sort?.columnIndex === j ? sort.direction : undefined}
              onClick={() => onSortColumn(j)}
            >
              {col}
              {sort?.columnIndex === j &&
                (sort.direction === "ascending" ? (
                  <ArrowUp size={11} className="result-table__sort" />
                ) : (
                  <ArrowDown size={11} className="result-table__sort" />
                ))}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {result.rows.map((row, i) => {
          const abs = rowOffset + i;
          const change = rowChanges.get(row);
          return (
            <tr key={abs} className={change?.isAdded ? "is-added" : undefined}>
              <td
                className="result-table__rownum"
                onContextMenu={(e) =>
                  onRowContextMenu(e, {
                    rowIndex: abs,
                    row,
                    columns: result.columns,
                  })
                }
              >
                {abs + 1}
              </td>
              {row.map((cell, j) =>
                editedCell?.rowIndex === abs && editedCell.colIndex === j ? (
                  <CellEditor key={j} value={cell} onSubmit={onSubmitCellEdit} onCancel={onCancelCellEdit} />
                ) : (
                  <CellTd
                    key={j}
                    value={cell}
                    previousValue={change?.previousValues?.get(j)}
                    hasChanged={change?.previousValues?.has(j) ?? false}
                    onContextMenu={(e) =>
                      onCellContextMenu(e, {
                        col: result.columns[j],
                        colIndex: j,
                        value: cell,
                        rowIndex: abs,
                        row,
                        columns: result.columns,
                      })
                    }
                  />
                ),
              )}
            </tr>
          );
        })}
        {removedRows.slice(0, MAX_REMOVED_ROWS_SHOWN).map((row, i) => (
          <tr key={`removed-${i}`} className="is-removed" title="Gone since the baseline">
            <td className="result-table__rownum">−</td>
            {row.map((cell, j) => (
              <td key={j}>{cell === null ? <em>null</em> : String(cell)}</td>
            ))}
          </tr>
        ))}
        {removedRows.length > MAX_REMOVED_ROWS_SHOWN && (
          <tr className="is-removed">
            <td className="result-table__rownum">−</td>
            <td colSpan={result.columns.length}>and {removedRows.length - MAX_REMOVED_ROWS_SHOWN} more removed rows</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

function CellTd({
  value,
  previousValue,
  hasChanged,
  onContextMenu,
}: {
  value: Cell;
  /** The baseline's value, when this cell changed since. */
  previousValue?: Cell;
  hasChanged: boolean;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const changedClass = hasChanged ? " is-changed" : "";
  const previousText = hasChanged ? `Was: ${previousValue === null ? "NULL" : String(previousValue)}` : undefined;
  if (value === null) {
    return (
      <td className={`is-null${changedClass}`} title={previousText} onContextMenu={onContextMenu}>
        <em>null</em>
      </td>
    );
  }
  const isNumber = typeof value === "number";
  const text = String(value);
  return (
    <td
      className={`${isNumber ? "is-number" : ""}${changedClass}`.trim() || undefined}
      title={previousText ? `${text}\n${previousText}` : text}
      onContextMenu={onContextMenu}
      onDoubleClick={() => copy(text)}
    >
      {text}
    </td>
  );
}

/** One line above the table: what changed since the baseline. */
function BaselineSummary({ diff, isTruncated }: { diff: ResultDiff | null; isTruncated: boolean }) {
  const text = diff ? summarizeDiff(diff) : "The baseline has other columns: nothing to compare.";
  return (
    <div className="result-diff">
      <span className="result-diff__label">Since baseline</span>
      <span>{text}</span>
      {isTruncated && <span className="text-muted">(fetched rows only)</span>}
    </div>
  );
}

/** Enter opens the UPDATE in a new block; Escape or leaving the field
 *  changes nothing. */
function CellEditor({
  value,
  onSubmit,
  onCancel,
}: {
  value: Cell;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  return (
    <td className="result-table__editing">
      <input
        autoFocus
        className="result-table__cell-input nodrag"
        value={text}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setText(event.target.value)}
        onBlur={onCancel}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onSubmit(text);
          }
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
      />
    </td>
  );
}

// ============================================================================
// Shared helpers
// ============================================================================
/** Rebuild a nested group into a plain JSON object: parent fields + a child
 *  array under the detected label. Column order is preserved. Called only for
 *  the groups currently on screen. */
function groupToObject(
  g: NestedGroup,
  shape: NestedShape,
  columns: string[],
): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const i of shape.parentIndexes) o[uniqueKey(o, columns[i])] = g.parent[i];
  o[uniqueKey(o, shape.childLabel)] = g.children.map((row) => {
    const c: Record<string, Cell> = {};
    for (const i of shape.childIndexes) c[uniqueKey(c, columns[i])] = row[i];
    return c;
  });
  return o;
}

// ============================================================================
// Cell / row context-menu actions (table view)
// ============================================================================
function rowAsInsert(row: Cell[], columns: string[], table: string, dialect: DbEngine): string {
  const cols = columns.map((column) => quoteIdent(column, dialect)).join(", ");
  const vals = row.map((value) => sqlLiteral(value, dialect)).join(", ");
  return `INSERT INTO ${table} (${cols}) VALUES (${vals});`;
}

/** Quoted target table name, or a placeholder to fill in by hand. */
function tableOrPlaceholder(env: ActionEnv): string {
  return env.target.ok ? quoteTableName(env.target.target.table, env.dialect) : "«table»";
}

/** A "→ new block" row action, disabled (with the reason) without a target. */
function rowAction(
  env: ActionEnv,
  label: string,
  build: (t: RowTarget) => { title: string; sql: string },
  danger = false,
): MenuAction {
  if (!env.target.ok) return { label, danger, disabled: true, hint: env.target.reason };
  const target = env.target.target;
  return {
    label,
    danger,
    onClick: () => {
      const { title, sql } = build(target);
      env.openSql(title, sql);
    },
  };
}

const EDIT_CELL_LABEL = "Edit value → new block";

/** Edit the cell in place; the change is an UPDATE to review, never applied directly. */
function editCellAction(ctx: CellCtx, env: ActionEnv, isKey: boolean): MenuAction {
  if (!env.target.ok) return { label: EDIT_CELL_LABEL, disabled: true, hint: env.target.reason };
  if (isKey) return { label: EDIT_CELL_LABEL, disabled: true, hint: "A primary-key column can't be edited here." };
  return {
    label: EDIT_CELL_LABEL,
    hint: "Generates the UPDATE in a new block, to review and run",
    onClick: () => env.editCell(ctx),
  };
}

function cellActions(ctx: CellCtx, env: ActionEnv): MenuAction[] {
  const { col, colIndex, value, row, columns } = ctx;
  const where = sqlEquals(col, value, env.dialect);
  const text = value === null ? "" : String(value);
  const table = tableOrPlaceholder(env);
  const keyWhere = env.target.ok
    ? rowKeyCondition(env.target.target, row, columns)
    : "«pk» = «id»";
  const isKey = env.target.ok && isKeyColumn(env.target.target, colIndex);

  return [
    { label: "View value…", hint: "The whole value; JSON is pretty-printed", onClick: () => env.viewCell(ctx) },
    { label: "View row as record…", hint: "One line per column", onClick: () => env.viewRow(ctx) },
    { label: "Copy value", onClick: () => copy(text), disabled: value === null },
    { label: "Copy column name", onClick: () => copy(col) },
    { label: "Copy as JSON", onClick: () => copy(JSON.stringify(value)) },
    { separator: true },
    { label: "Copy WHERE clause", onClick: () => copy(where) },
    {
      label: "Copy SELECT filter",
      onClick: () => copy(`SELECT * FROM ${table} WHERE ${where};`),
    },
    {
      label: "Copy UPDATE template",
      onClick: () =>
        copy(
          `UPDATE ${table} SET ${quoteIdent(col, env.dialect)} = ${sqlLiteral(value, env.dialect)} WHERE ${keyWhere};`,
        ),
    },
    { separator: true },
    { label: "Copy row as JSON", onClick: () => copy(rowAsJson(row, columns)) },
    { label: "Copy row as INSERT", onClick: () => copy(rowAsInsert(row, columns, table, env.dialect)) },
    { separator: true },
    isKey || value === null
      ? {
          label: "Set NULL → new block",
          disabled: true,
          hint: isKey ? "A primary-key column can't be set to NULL." : "The value is already NULL.",
        }
      : rowAction(env, "Set NULL → new block", (t) => ({
          title: `Set ${col} NULL — ${t.table}`,
          sql: updateCellSql(t, row, columns, colIndex, null),
        })),
    editCellAction(ctx, env, isKey),
    rowAction(env, "Open row in new block", (t) => ({
      title: `Row — ${t.table}`,
      sql: selectRowSql(t, row, columns),
    })),
  ];
}

/** One "stop session" entry per session id the row holds (running queries,
 *  blocked sessions…), opening the statement in a block to review. */
function stopSessionActions(ctx: RowCtx, env: ActionEnv): MenuAction[] {
  return sessionIdColumns(ctx.columns, env.dialect).flatMap(({ name, index }) => {
    const sessionId = sessionIdOf(ctx.row[index]);
    if (sessionId === null) return [];
    return [
      {
        label: `Stop session ${sessionId} (${name}) → new block`,
        hint: "Cancels its running statement; ending the whole session is left commented out",
        danger: true,
        onClick: () => env.openSql(`Stop session ${sessionId}`, stopSessionSql(sessionId, env.dialect)),
      },
    ];
  });
}

function rowActions(ctx: RowCtx, env: ActionEnv): MenuAction[] {
  const { row, columns } = ctx;
  const sessionActions = stopSessionActions(ctx, env);
  return [
    { label: "View row as record…", hint: "One line per column", onClick: () => env.viewRow(ctx) },
    { separator: true },
    { label: "Copy row as JSON", onClick: () => copy(rowAsJson(row, columns)) },
    {
      label: "Copy row as INSERT",
      onClick: () => copy(rowAsInsert(row, columns, tableOrPlaceholder(env), env.dialect)),
    },
    {
      label: "Copy row as TSV",
      onClick: () => copy(row.map((v) => (v === null ? "" : String(v))).join("\t")),
    },
    { separator: true },
    rowAction(env, "Open row in new block", (t) => ({
      title: `Row — ${t.table}`,
      sql: selectRowSql(t, row, columns),
    })),
    rowAction(env, "Duplicate row → new block", (t) => ({
      title: `Duplicate row — ${t.table}`,
      sql: duplicateRowSql(t, row, columns),
    })),
    rowAction(
      env,
      "Delete row → new block",
      (t) => ({ title: `Delete row — ${t.table}`, sql: deleteRowSql(t, row, columns) }),
      true,
    ),
    ...(sessionActions.length > 0 ? [{ separator: true as const }, ...sessionActions] : []),
  ];
}
