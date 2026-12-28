/**
 * Changes made in a result's rows and not written yet: cells changed, rows
 * deleted, rows added. They stay beside the result, which keeps the values the
 * database returned, until they are reviewed as SQL (see `rowEditsSql`).
 *
 * A row is known by its place in `result.rows`, never by where the table
 * shows it: sorting, filtering and paging don't move an edit to another row.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { Cell } from "./resultShape";

/** Values by column index of the result. */
export type CellValues = Readonly<Record<number, Cell>>;

export interface AddedRow {
  id: string;
  /** A column left out takes the database's default. */
  values: CellValues;
  /** Columns of the row it duplicates that the result only shows a label
   *  for (see `opaqueCells`): left out, and the table says so. */
  notCopiedColumns?: readonly number[];
}

/** A row of the result by its index in `result.rows`, or an added row by its id. */
export type RowKey = number | string;

export interface RowEdits {
  /** Changed cells by row index. A deleted row keeps its own: restoring it
   *  brings them back. */
  readonly changedCells: Readonly<Record<number, CellValues>>;
  readonly deletedRowIndexes: readonly number[];
  readonly addedRows: readonly AddedRow[];
  /** The block these edits are written in, once reviewed. */
  readonly review?: RowEditsReview;
}

/** The SQL block showing the edits. It follows them as long as its SQL is
 *  the one generated. */
export interface RowEditsReview {
  blockId: string;
  sql: string;
}

/** A script can return several result sets: each has its own edits, by its index. */
export type RowEditsByResultSet = Readonly<Record<number, RowEdits>>;

export const NO_ROW_EDITS: RowEdits = { changedCells: {}, deletedRowIndexes: [], addedRows: [] };

/** Write a value in a cell. Back to the value the database returned, a cell
 *  of the result is no longer an edit. */
export function setCell(edits: RowEdits, rowKey: RowKey, columnIndex: number, value: Cell, rows: Cell[][]): RowEdits {
  if (typeof rowKey === "string") {
    return updateAddedRow(edits, rowKey, (values) => ({ ...values, [columnIndex]: value }));
  }
  if (rows[rowKey][columnIndex] === value) return revertCell(edits, rowKey, columnIndex);
  return withChangedCells(edits, rowKey, { ...edits.changedCells[rowKey], [columnIndex]: value });
}

/** Back to the database's value, or to its default in an added row. */
export function revertCell(edits: RowEdits, rowKey: RowKey, columnIndex: number): RowEdits {
  if (typeof rowKey === "string") {
    return updateAddedRow(edits, rowKey, (values) => withoutKey(values, columnIndex));
  }
  return withChangedCells(edits, rowKey, withoutKey(edits.changedCells[rowKey] ?? {}, columnIndex));
}

/** Delete a row of the result, or give up an added one. */
export function deleteRow(edits: RowEdits, rowKey: RowKey): RowEdits {
  if (typeof rowKey === "string") {
    return { ...edits, addedRows: edits.addedRows.filter((row) => row.id !== rowKey) };
  }
  if (edits.deletedRowIndexes.includes(rowKey)) return edits;
  return { ...edits, deletedRowIndexes: [...edits.deletedRowIndexes, rowKey] };
}

/** Keep a row that was to be deleted, with the changes it had. */
export function restoreRow(edits: RowEdits, rowIndex: number): RowEdits {
  return { ...edits, deletedRowIndexes: edits.deletedRowIndexes.filter((index) => index !== rowIndex) };
}

export function revertRowCells(edits: RowEdits, rowIndex: number): RowEdits {
  return withChangedCells(edits, rowIndex, {});
}

export function addRow(
  edits: RowEdits,
  values: CellValues = {},
  notCopiedColumns?: readonly number[],
): RowEdits {
  const usedNumbers = edits.addedRows.map((row) => Number(row.id.slice(ADDED_ROW_PREFIX.length)));
  const id = `${ADDED_ROW_PREFIX}${Math.max(0, ...usedNumbers) + 1}`;
  return { ...edits, addedRows: [...edits.addedRows, { id, values, notCopiedColumns }] };
}

const ADDED_ROW_PREFIX = "added-";

function updateAddedRow(edits: RowEdits, id: string, change: (values: CellValues) => CellValues): RowEdits {
  return {
    ...edits,
    addedRows: edits.addedRows.map((row) => (row.id === id ? { ...row, values: change(row.values) } : row)),
  };
}

function withChangedCells(edits: RowEdits, rowIndex: number, cells: CellValues): RowEdits {
  const isUnchanged = Object.keys(cells).length === 0;
  const changedCells = isUnchanged
    ? withoutKey(edits.changedCells, rowIndex)
    : { ...edits.changedCells, [rowIndex]: cells };
  return { ...edits, changedCells };
}

function withoutKey<Value>(record: Readonly<Record<number, Value>>, key: number): Record<number, Value> {
  const { [key]: _removed, ...kept } = record;
  return kept;
}

// ---------------------------------------------------------------------------
// Reading the edits
// ---------------------------------------------------------------------------

/** The row as it will be once the edits are applied. */
export function editedRow(row: Cell[], changes: CellValues | undefined): Cell[] {
  if (!changes) return row;
  return row.map((value, columnIndex) => (columnIndex in changes ? changes[columnIndex] : value));
}

/** The rows to update: a changed row that is also deleted is only deleted. */
export function updatedRowIndexes(edits: RowEdits): number[] {
  const deleted = new Set(edits.deletedRowIndexes);
  return Object.keys(edits.changedCells)
    .map(Number)
    .filter((rowIndex) => !deleted.has(rowIndex));
}

export interface RowEditCount {
  changedCells: number;
  updatedRows: number;
  addedRows: number;
  deletedRows: number;
  /** Changes that can be undone one by one: cells, added rows, deleted rows. */
  total: number;
}

export function countRowEdits(edits: RowEdits): RowEditCount {
  const updated = updatedRowIndexes(edits);
  const changedCells = updated.reduce((count, index) => count + Object.keys(edits.changedCells[index]).length, 0);
  const addedRows = edits.addedRows.length;
  const deletedRows = edits.deletedRowIndexes.length;
  return {
    changedCells,
    updatedRows: updated.length,
    addedRows,
    deletedRows,
    total: changedCells + addedRows + deletedRows,
  };
}

/** Pending changes over every result set of a run. */
export function totalRowEdits(editsByResultSet: RowEditsByResultSet | undefined): number {
  return Object.values(editsByResultSet ?? {}).reduce((total, edits) => total + countRowEdits(edits).total, 0);
}

/** `3 cells in 2 rows, 1 row added, 1 row deleted`. */
export function describeRowEdits(edits: RowEdits): string {
  const { changedCells, updatedRows, addedRows, deletedRows } = countRowEdits(edits);
  const parts = [
    changedCells > 0 && `${plural(changedCells, "cell")} in ${plural(updatedRows, "row")}`,
    addedRows > 0 && `${plural(addedRows, "row")} added`,
    deletedRows > 0 && `${plural(deletedRows, "row")} deleted`,
  ];
  return parts.filter(Boolean).join(", ");
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
