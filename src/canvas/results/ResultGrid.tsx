import { memo } from "react";
import { ArrowDown, ArrowUp, Lock, Trash2, Undo2, X } from "lucide-react";
import type { ColumnInfo } from "../../types";
import type { CellValues, RowKey } from "../../domain/rowEdits";
import type { RowSort } from "../../domain/resultRows";
import type { Cell } from "../../domain/resultShape";
import type { CellBeingEdited } from "../../store/slices/rowEditsSlice";
import { CellEditor } from "./CellEditor";
import { copyToClipboard as copy } from "./clipboard";
import type { RowEditing } from "./useRowEditing";
import { valueLabel } from "./valueLabel";

/** Removed rows listed under the table; the summary still counts them all. */
const MAX_REMOVED_ROWS_SHOWN = 50;

/** How a displayed row differs from the baseline. */
export interface RowChange {
  isAdded: boolean;
  /** Previous value of each changed cell, by column index. */
  previousValues?: Map<number, Cell>;
}

/** One row of the grid, with the changes pending on it. */
export interface GridRow {
  key: RowKey;
  /** Place among the rows shown; null for an added row. */
  position: number | null;
  /** Undefined in an added row: the database fills the column. */
  values: (Cell | undefined)[];
  /** The row as the database returned it; null for an added row. */
  original: Cell[] | null;
  changes: CellValues;
  isDeleted: boolean;
  /** Added rows: columns of the duplicated row it couldn't copy. */
  notCopiedColumns?: readonly number[];
}

/** A cell of the grid, by its row and column. */
export interface CellPlace {
  row: GridRow;
  columnIndex: number;
}

interface ResultGridProps {
  columns: string[];
  rows: GridRow[];
  sort: RowSort | null;
  onSortColumn: (columnIndex: number) => void;
  onCellMenu: (event: React.MouseEvent, place: CellPlace) => void;
  onRowMenu: (event: React.MouseEvent, row: GridRow) => void;
  /** What changed since the baseline, by row as the database returned it. */
  baselineChanges: Map<Cell[], RowChange>;
  removedRows: Cell[][];
  /** Null when the rows can't be written back. */
  editing: RowEditing | null;
  /** The cell whose field is open. */
  openCell: Pick<CellBeingEdited, "rowKey" | "columnIndex"> | null;
}

/** The result as a spreadsheet: added rows first, then the rows of the page. */
export function ResultGrid({
  columns,
  rows,
  sort,
  onSortColumn,
  onCellMenu,
  onRowMenu,
  baselineChanges,
  removedRows,
  editing,
  openCell,
}: ResultGridProps) {
  return (
    <table className={`result-table${editing ? " is-editable" : ""}`}>
      <thead>
        <tr>
          <th className="result-table__rownum">#</th>
          {columns.map((column, columnIndex) => (
            // Index key: column names may repeat (`SELECT a.id, b.id`).
            <SortableHeader
              key={columnIndex}
              column={column}
              direction={sort?.columnIndex === columnIndex ? sort.direction : undefined}
              onSort={() => onSortColumn(columnIndex)}
            />
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <ResultRow
            key={row.key}
            row={row}
            baselineChange={row.original ? baselineChanges.get(row.original) : undefined}
            editing={editing}
            openColumnIndex={openCell?.rowKey === row.key ? openCell.columnIndex : undefined}
            onCellMenu={onCellMenu}
            onRowMenu={onRowMenu}
          />
        ))}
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
            <td colSpan={columns.length}>and {removedRows.length - MAX_REMOVED_ROWS_SHOWN} more removed rows</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

interface SortableHeaderProps {
  column: string;
  direction?: RowSort["direction"];
  onSort: () => void;
}

function SortableHeader({ column, direction, onSort }: SortableHeaderProps) {
  const Arrow = direction === "ascending" ? ArrowUp : ArrowDown;
  return (
    <th
      className="result-table__sortable nodrag"
      title="Sort by this column (click again to reverse, then to clear)"
      aria-sort={direction}
      onClick={onSort}
    >
      {column}
      {direction && <Arrow size={11} className="result-table__sort" />}
    </th>
  );
}

interface ResultRowProps extends Pick<ResultGridProps, "editing" | "onCellMenu" | "onRowMenu"> {
  row: GridRow;
  baselineChange?: RowChange;
  /** The column whose field is open, when it is in this row. */
  openColumnIndex?: number;
}

function rowClassName(row: GridRow, baselineChange: RowChange | undefined): string | undefined {
  if (row.isDeleted) return "is-pending-delete";
  if (row.original === null) return "is-pending-add";
  return baselineChange?.isAdded ? "is-added" : undefined;
}

/** Memoised: a page may show thousands of rows, and a gesture changes one. */
const ResultRow = memo(function ResultRow({
  row,
  baselineChange,
  editing,
  openColumnIndex,
  onCellMenu,
  onRowMenu,
}: ResultRowProps) {
  const isAddedRow = row.original === null;
  return (
    <tr className={rowClassName(row, baselineChange)}>
      <RowNumberCell row={row} editing={editing} onContextMenu={(event) => onRowMenu(event, row)} />
      {row.values.map((value, columnIndex) => {
        if (editing && columnIndex === openColumnIndex) {
          return (
            <CellEditor
              key={columnIndex}
              value={value}
              canUseDefault={isAddedRow}
              onSubmitText={(text, exit) => editing.submitText(row, columnIndex, text, exit)}
              onSetNull={() => editing.setValue(row.key, columnIndex, null)}
              onUseDefault={() => editing.revertCell(row.key, columnIndex)}
              onCancel={(exit) => editing.leaveCell(row.key, columnIndex, exit)}
            />
          );
        }
        const isEdited = !isAddedRow && !row.isDeleted && columnIndex in row.changes;
        const previousValue = isEdited
          ? row.original![columnIndex]
          : baselineChange?.previousValues?.get(columnIndex);
        const refusal = editing?.cellRefusalOf(row.key, columnIndex) ?? null;
        return (
          <ValueCell
            key={columnIndex}
            value={value}
            column={editing?.target.columns[columnIndex]}
            mark={isEdited ? "edited" : baselineChange?.previousValues?.has(columnIndex) ? "changed" : undefined}
            previousValue={previousValue}
            isNotCopied={row.notCopiedColumns?.includes(columnIndex)}
            refusal={refusal}
            onContextMenu={(event) => onCellMenu(event, { row, columnIndex })}
            onEdit={editing && !row.isDeleted && refusal === null ? () => editing.startEditing(row.key, columnIndex) : undefined}
            onRevert={isEdited && editing ? () => editing.revertCell(row.key, columnIndex) : undefined}
          />
        );
      })}
    </tr>
  );
});

const ROW_ICON_SIZE = 12;

interface RowNumberCellProps {
  row: GridRow;
  editing: RowEditing | null;
  onContextMenu: (event: React.MouseEvent) => void;
}

/** The row's number, giving way on hover to what can be done with the row. */
function RowNumberCell({ row, editing, onContextMenu }: RowNumberCellProps) {
  const isAddedRow = row.original === null;
  const label = isAddedRow ? "+" : row.position;
  const refusal = editing?.rowRefusalOf(row.key) ?? null;
  const action = row.isDeleted
    ? { title: "Keep this row", Icon: Undo2, run: () => editing?.restoreRow(row.key) }
    : isAddedRow
      ? { title: "Remove this new row", Icon: X, run: () => editing?.deleteRow(row.key) }
      : { title: "Delete this row", Icon: Trash2, run: () => editing?.deleteRow(row.key) };
  return (
    <td className="result-table__rownum" onContextMenu={onContextMenu}>
      <span className="result-table__rownum-label">{label}</span>
      {refusal && (
        <span className="result-table__row-action" title={refusal}>
          <Lock size={ROW_ICON_SIZE} />
        </span>
      )}
      {editing && !refusal && (
        <button className="result-table__row-action nodrag" title={action.title} onClick={action.run}>
          <action.Icon size={ROW_ICON_SIZE} />
        </button>
      )}
    </td>
  );
}

/** What the database will put in a column an added row leaves out. */
function defaultHint(column: ColumnInfo | undefined, isNotCopied: boolean): { label: string; title: string } {
  const filled = databaseFill(column);
  if (!isNotCopied) return filled;
  return {
    label: "not copied",
    title: `Binary or special value: the result only shows a label for it.\nLeft out of this copy. ${filled.title}`,
  };
}

function databaseFill(column: ColumnInfo | undefined): { label: string; title: string } {
  if (column?.generated) return { label: "auto", title: "The database assigns it" };
  if (column?.default !== undefined) return { label: "default", title: `Default: ${column.default}` };
  if (column?.notnull) return { label: "required", title: "No default, and it can't be NULL: give it a value" };
  return { label: "default", title: "No default: it will be NULL" };
}

interface ValueCellProps {
  value: Cell | undefined;
  /** The table's column, to say what an added row's blank becomes. */
  column?: ColumnInfo;
  /** `edited`: changed here, not written yet. `changed`: differs from the baseline. */
  mark?: "edited" | "changed";
  /** The value before the marked change. */
  previousValue?: Cell;
  /** The duplicated row had a value here that the copy misses. */
  isNotCopied?: boolean;
  /** Why the cell can't be edited, when that is about this cell or row. */
  refusal: string | null;
  onContextMenu: (event: React.MouseEvent) => void;
  /** Absent when the cell can't be edited: a double-click then copies it. */
  onEdit?: () => void;
  onRevert?: () => void;
}

function ValueCell({
  value,
  column,
  mark,
  previousValue,
  isNotCopied = false,
  refusal,
  onContextMenu,
  onEdit,
  onRevert,
}: ValueCellProps) {
  const isBlank = value === null || value === undefined || value === "";
  const defaulted = value === undefined ? defaultHint(column, isNotCopied) : null;
  const classNames = [
    typeof value === "number" && "is-number",
    isBlank && "is-null",
    defaulted && (isNotCopied || defaulted.label === "required") && "is-required",
    mark && `is-${mark}`,
  ].filter(Boolean);
  const title = [
    defaulted?.title ?? valueLabel(value),
    mark && `Was: ${valueLabel(previousValue)}`,
    !defaulted && refusal,
  ].filter(Boolean);

  return (
    <td
      className={classNames.join(" ") || undefined}
      title={title.join("\n")}
      onContextMenu={onContextMenu}
      onDoubleClick={onEdit ?? (() => !isBlank && copy(String(value)))}
    >
      {isBlank ? <em>{defaulted?.label ?? (value === null ? "null" : "empty")}</em> : String(value)}
      {onRevert && (
        <button className="result-table__revert nodrag" title={`Back to ${valueLabel(previousValue)}`} onClick={onRevert}>
          <Undo2 size={11} />
        </button>
      )}
    </td>
  );
}
