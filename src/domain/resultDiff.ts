/**
 * What changed between a block's baseline result and its latest one: rows
 * added, rows removed, and — when rows have a primary key to match them by —
 * the cells that changed. For checking what a migration or a fix did.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { QueryResult } from "../types";
import type { Cell } from "./resultShape";

export interface ResultDiff {
  /** Indexes, in the latest rows, of rows the baseline did not have. */
  addedRowIndexes: Set<number>;
  /** Previous value of each changed cell, by column index, by index in the
   *  latest rows (keyed rows only). */
  changedCellsByRow: Map<number, Map<number, Cell>>;
  /** Baseline rows that are gone. */
  removedRows: Cell[][];
}

/** Null when the two results don't have the same columns: nothing to compare. */
export function diffResults(baseline: QueryResult, latest: QueryResult, keyIndexes: number[] = []): ResultDiff | null {
  if (!haveSameColumns(baseline, latest)) return null;
  return keyIndexes.length > 0
    ? diffByKey(baseline.rows, latest.rows, keyIndexes)
    : diffWholeRows(baseline.rows, latest.rows);
}

export function hasDifferences(diff: ResultDiff): boolean {
  return diff.addedRowIndexes.size > 0 || diff.changedCellsByRow.size > 0 || diff.removedRows.length > 0;
}

/** "+2 rows, −1 row, 3 changed" (only what applies), or "No change". */
export function summarizeDiff(diff: ResultDiff): string {
  const parts = [
    diff.addedRowIndexes.size > 0 ? `+${countLabel(diff.addedRowIndexes.size)}` : null,
    diff.removedRows.length > 0 ? `−${countLabel(diff.removedRows.length)}` : null,
    diff.changedCellsByRow.size > 0 ? `${diff.changedCellsByRow.size} changed` : null,
  ];
  const summary = parts.filter(Boolean).join(", ");
  return summary === "" ? "No change" : summary;
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "row" : "rows"}`;
}

function haveSameColumns(first: QueryResult, second: QueryResult): boolean {
  return (
    first.columns.length === second.columns.length &&
    first.columns.every((column, index) => column === second.columns[index])
  );
}

/** JSON keeps 1 and "1" apart, and null apart from "null". */
function cellsKey(cells: Cell[]): string {
  return JSON.stringify(cells);
}

function diffByKey(baselineRows: Cell[][], latestRows: Cell[][], keyIndexes: number[]): ResultDiff {
  const keyOf = (row: Cell[]) => cellsKey(keyIndexes.map((index) => row[index]));
  const baselineByKey = new Map(baselineRows.map((row) => [keyOf(row), row]));
  const latestKeys = new Set<string>();
  const addedRowIndexes = new Set<number>();
  const changedCellsByRow = new Map<number, Map<number, Cell>>();

  latestRows.forEach((row, rowIndex) => {
    const key = keyOf(row);
    latestKeys.add(key);
    const before = baselineByKey.get(key);
    if (!before) {
      addedRowIndexes.add(rowIndex);
      return;
    }
    const changed = new Map(
      row.flatMap((cell, columnIndex) =>
        cell === before[columnIndex] ? [] : [[columnIndex, before[columnIndex]] as const],
      ),
    );
    if (changed.size > 0) changedCellsByRow.set(rowIndex, changed);
  });

  const removedRows = baselineRows.filter((row) => !latestKeys.has(keyOf(row)));
  return { addedRowIndexes, changedCellsByRow, removedRows };
}

/** Without a key, a changed row reads as one removed and one added; equal
 *  rows are matched one for one, so duplicates count. */
function diffWholeRows(baselineRows: Cell[][], latestRows: Cell[][]): ResultDiff {
  const unmatched = new Map<string, Cell[][]>();
  for (const row of baselineRows) {
    const key = cellsKey(row);
    unmatched.set(key, [...(unmatched.get(key) ?? []), row]);
  }
  const addedRowIndexes = new Set<number>();
  latestRows.forEach((row, rowIndex) => {
    const sameRows = unmatched.get(cellsKey(row));
    if (sameRows && sameRows.length > 0) sameRows.pop();
    else addedRowIndexes.add(rowIndex);
  });
  const removedRows = [...unmatched.values()].flat();
  return { addedRowIndexes, changedCellsByRow: new Map(), removedRows };
}
