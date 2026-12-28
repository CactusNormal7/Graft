/**
 * Cells whose value the backend could not send: binary data, an infinite
 * number… The result shows a label in their place (`<3 bytes>`), which must
 * never be written back as if it were the value. The backend says which
 * cells they are: a text reading `<3 bytes>` stays a text.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { QueryResult } from "../types";

/** Indexes of the columns holding a label, by row index of the result. */
export type OpaqueColumnsByRow = ReadonlyMap<number, ReadonlySet<number>>;

export const NO_OPAQUE_COLUMNS: ReadonlySet<number> = new Set();

export function opaqueColumnsByRow({ opaque_cells = [] }: Pick<QueryResult, "opaque_cells">): OpaqueColumnsByRow {
  const byRow = new Map<number, Set<number>>();
  for (const [rowIndex, columnIndex] of opaque_cells) {
    const columns = byRow.get(rowIndex) ?? new Set<number>();
    byRow.set(rowIndex, columns.add(columnIndex));
  }
  return byRow;
}

/** The rows with NULL in place of the labels, for SQL that would write them. */
export function rowsWithoutLabels(result: Pick<QueryResult, "rows" | "opaque_cells">): QueryResult["rows"] {
  const opaqueColumns = opaqueColumnsByRow(result);
  return result.rows.map((row, rowIndex) => {
    const hidden = opaqueColumns.get(rowIndex);
    return hidden ? row.map((value, columnIndex) => (hidden.has(columnIndex) ? null : value)) : row;
  });
}
