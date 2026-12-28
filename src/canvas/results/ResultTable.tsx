import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import type { ChartConfig, QueryResult, ResultView } from "../../types";
import { connectionOfBlock, dialectOfBlock } from "../../store/projectSnapshot";
import { rowTargetOf, shownResultSetIndex } from "../../store/pendingRowEdits";
import { useGraftStore } from "../../store/useGraftStore";
import { ContextMenu, type MenuAction } from "../../components/ui/ContextMenu";
import { filterRows, nextSort, sortRows, type RowSort } from "../../domain/resultRows";
import { diffResults, summarizeDiff, type ResultDiff } from "../../domain/resultDiff";
import {
  buildNestedGroups,
  detectNestedShape,
  rowToObject,
  uniqueKey,
  type Cell,
  type NestedGroup,
  type NestedShape,
} from "../../domain/resultShape";
import { NO_OPAQUE_COLUMNS, opaqueColumnsByRow } from "../../domain/opaqueCells";
import {
  NO_ROW_EDITS,
  countRowEdits,
  editedRow,
  type RowEdits,
  type RowEditsByResultSet,
  type RowKey,
} from "../../domain/rowEdits";
import { CellValueModal } from "./CellValueModal";
import { ChartView } from "./ChartView";
import { JsonTreeView } from "./JsonTreeView";
import { PlanView } from "./PlanView";
import { ResultGrid, type CellPlace, type GridRow, type RowChange } from "./ResultGrid";
import { RowEditBar } from "./RowEditBar";
import { RowRecordModal } from "./RowRecordModal";
import { cellMenu, rowMenu, type MenuContext } from "./rowMenus";
import { usePlan } from "./usePlan";
import { useRowEditing } from "./useRowEditing";

interface ResultTableProps {
  /** The node showing the result: its block, or a separate result block. */
  holderId: string;
  result: QueryResult;
  /** Changes pending on the result's rows. */
  rowEdits?: RowEditsByResultSet;
  /** A run is about to replace the rows: editing them now would be lost. */
  isAboutToChange?: boolean;
  view: ResultView;
  /** Chart-view config (persisted on the block); undefined until first shown. */
  chartConfig?: ChartConfig;
  /** Called when the user edits the chart config from the chart view. */
  onChartConfigChange?: (config: ChartConfig) => void;
  /** A kept earlier result: the table marks what changed since. */
  baseline?: QueryResult;
}

/** Changes by row object, so they survive sorting and filtering. */
function changesByRow(diff: ResultDiff | null, rows: Cell[][]): Map<Cell[], RowChange> {
  const changes = new Map<Cell[], RowChange>();
  if (!diff) return changes;
  for (const index of diff.addedRowIndexes) changes.set(rows[index], { isAdded: true });
  for (const [index, previousValues] of diff.changedCellsByRow) changes.set(rows[index], { isAdded: false, previousValues });
  return changes;
}

/** The added rows of `edits`, shown whatever the sort, filter and page. */
function addedGridRows(edits: RowEdits, columnCount: number): GridRow[] {
  return edits.addedRows.map((row) => ({
    key: row.id,
    position: null,
    values: Array.from({ length: columnCount }, (_, columnIndex) => row.values[columnIndex]),
    original: null,
    changes: row.values,
    isDeleted: false,
    notCopiedColumns: row.notCopiedColumns,
  }));
}

/** A row of the result as it was read; `rowIndex` is its place in the
 *  result, `position` its place on screen. */
function unchangedGridRow(row: Cell[], rowIndex: number, position: number): GridRow {
  return { key: rowIndex, position, values: row, original: row, changes: {}, isDeleted: false };
}

/** The rows with their pending changes. A row without any stays the same
 *  object, so it isn't rendered again. */
function withPendingChanges(rows: GridRow[], edits: RowEdits): GridRow[] {
  const deletedRowIndexes = new Set<RowKey>(edits.deletedRowIndexes);
  return rows.map((row) => {
    const changes = edits.changedCells[row.key as number];
    const isDeleted = deletedRowIndexes.has(row.key);
    if (!changes && !isDeleted) return row;
    return { ...row, values: editedRow(row.original!, changes), changes: changes ?? {}, isDeleted };
  });
}

/** Default rows (or JSON items) shown per page. */
const DEFAULT_PAGE_SIZE = 100;
type PageSize = number | "all";
const PAGE_SIZES: PageSize[] = [50, 100, 500, "all"];
/** Below this many rows a filter field is clutter: everything is visible. */
const FILTER_MIN_ROWS = 10;

export const ResultTable = memo(function ResultTable({
  holderId,
  result,
  rowEdits,
  isAboutToChange = false,
  view,
  chartConfig,
  onChartConfigChange,
  baseline,
}: ResultTableProps) {
  const [menu, setMenu] = useState<
    | { x: number; y: number; actions: MenuAction[] }
    | null
  >(null);

  const databaseId = result.source?.databaseId;
  const dbSchema = useGraftStore((s) => s.dbSchema);
  const activeDatabaseId = useGraftStore((s) => s.activeDatabaseId);
  const connection = useGraftStore((s) => connectionOfBlock(s, { databaseId }));
  const dialect = useGraftStore((s) => dialectOfBlock(s, { databaseId }));
  const actions = useGraftStore.getState;
  const target = useMemo(
    () => rowTargetOf(actions(), result),
    // What the answer reads in the store.
    [actions, result, dbSchema, activeDatabaseId, connection],
  );
  const edits = rowEdits?.[shownResultSetIndex(result)] ?? NO_ROW_EDITS;
  const opaqueColumns = useMemo(() => opaqueColumnsByRow(result), [result]);
  const editing = useRowEditing({
    holderId,
    rows: result.rows,
    opaqueColumns,
    target: target.ok && !isAboutToChange ? target.target : null,
  });
  const openCell = useGraftStore((s) => (s.cellBeingEdited?.holderId === holderId ? s.cellBeingEdited : null));
  const diff = useMemo(
    () => (baseline ? diffResults(baseline, result, target.ok ? target.target.keyIndexes : []) : null),
    [baseline, result, target],
  );
  const rowChanges = useMemo(() => changesByRow(diff, result.rows), [diff, result.rows]);

  const [viewedCell, setViewedCell] = useState<{ column: string; value: Cell } | null>(null);
  const [viewedRowIndex, setViewedRowIndex] = useState<number | null>(null);
  // Kept as long as the rows can be: they hold on to the menus it opens.
  const menuContext = useMemo<MenuContext>(
    () => ({
      columns: result.columns,
      dialect,
      target,
      editing,
      opaqueColumnsOf: (rowIndex) => opaqueColumns.get(rowIndex) ?? NO_OPAQUE_COLUMNS,
      openSql: (title, sql) => actions().openSqlBlock({ title, sql, blockType: "script", databaseId }),
      viewCell: (column, value) => setViewedCell({ column, value }),
      viewRow: (position) => setViewedRowIndex(position - 1),
    }),
    [result.columns, dialect, target, editing, opaqueColumns, actions, databaseId],
  );

  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<RowSort | null>(null);
  const [filterText, setFilterText] = useState("");

  // Another query's columns make the sort and filter meaningless.
  const columnsKey = result.columns.join("\u0000");
  useEffect(() => {
    setSort(null);
    setFilterText("");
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
  // Sorting and filtering keep the row objects: they lead back to each row's place.
  const rowIndexes = useMemo(() => new Map(result.rows.map((row, index) => [row, index])), [result.rows]);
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

  const openMenu = useCallback((event: React.MouseEvent, menuActions: MenuAction[]) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, actions: menuActions });
  }, []);
  const openCellMenu = useCallback(
    (event: React.MouseEvent, place: CellPlace) => openMenu(event, cellMenu(place, menuContext)),
    [openMenu, menuContext],
  );
  const openRowMenu = useCallback(
    (event: React.MouseEvent, row: GridRow) => openMenu(event, rowMenu(row, menuContext)),
    [openMenu, menuContext],
  );

  const pageRows = useMemo(
    () => tableRows.slice(start, end).map((row, i) => unchangedGridRow(row, rowIndexes.get(row)!, start + i + 1)),
    [tableRows, start, end, rowIndexes],
  );
  const gridRows = useMemo(
    () => [...addedGridRows(edits, result.columns.length), ...withPendingChanges(pageRows, edits)],
    [pageRows, edits, result.columns.length],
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
      <ResultGrid
        columns={result.columns}
        rows={gridRows}
        sort={sort}
        onSortColumn={(columnIndex) => setSort((current) => nextSort(current, columnIndex))}
        onCellMenu={openCellMenu}
        onRowMenu={openRowMenu}
        baselineChanges={rowChanges}
        removedRows={diff && clampedPage === pageCount - 1 ? diff.removedRows : []}
        editing={editing}
        openCell={editing && openCell}
      />
    );
  })();

  // Show the pager once there's more than a default page worth of data, or
  // whenever the chosen page size splits the result (a smaller size picked on
  // a previous, larger result must not hide rows). Never in chart view, which
  // plots the whole result.
  const showPager = !isChart && !isPlan && (total > DEFAULT_PAGE_SIZE || pageCount > 1);

  const hasPendingEdits = countRowEdits(edits).total > 0;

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
      {(isTable || hasPendingEdits) && (
        <RowEditBar
          target={target}
          edits={edits}
          onAddRow={isTable && editing ? editing.addEmptyRow : undefined}
          onDiscardAll={() => void actions().discardRowEdits(holderId)}
          onReview={() => actions().reviewRowEdits(holderId)}
        />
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
        <CellValueModal column={viewedCell.column} value={viewedCell.value} onClose={() => setViewedCell(null)} />
      )}
      {viewedRowIndex !== null && (
        <RowRecordModal
          columns={result.columns}
          rows={tableRows.map((row) => editedRow(row, edits.changedCells[rowIndexes.get(row)!]))}
          initialIndex={viewedRowIndex}
          onClose={() => setViewedRowIndex(null)}
        />
      )}
    </div>
  );
});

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
