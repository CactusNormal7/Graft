/**
 * Sorting and filtering a result's rows on screen. The rows stay as the
 * database returned them; these return new arrays of the same row objects,
 * so row actions keep working on the original values.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { Cell } from "./resultShape";

export type SortDirection = "ascending" | "descending";

export interface RowSort {
  columnIndex: number;
  direction: SortDirection;
}

/** Clicking a column header cycles: ascending, descending, unsorted. */
export function nextSort(current: RowSort | null, columnIndex: number): RowSort | null {
  if (current?.columnIndex !== columnIndex) return { columnIndex, direction: "ascending" };
  return current.direction === "ascending" ? { columnIndex, direction: "descending" } : null;
}

/** Rows ordered by one column; NULLs always come last. A stable sort, so
 *  equal values keep the database's order. */
export function sortRows(rows: Cell[][], sort: RowSort | null): Cell[][] {
  if (!sort) return rows;
  const sign = sort.direction === "ascending" ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = left[sort.columnIndex];
    const b = right[sort.columnIndex];
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    return sign * compareCells(a, b);
  });
}

const TEXT_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareCells(a: Exclude<Cell, null>, b: Exclude<Cell, null>): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return TEXT_ORDER.compare(String(a), String(b));
}

/** Rows with a cell containing every word of `query`, ignoring case. */
export function filterRows(rows: Cell[][], query: string): Cell[][] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((row) => {
    const rowText = row.map((cell) => (cell === null ? "null" : String(cell).toLowerCase())).join("\u0000");
    return words.every((word) => rowText.includes(word));
  });
}
