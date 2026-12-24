/**
 * What hovering a name in the editor shows: the table under the pointer and
 * a short list of its columns.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { ColumnInfo, TableInfo } from "../types";
import { normalizeObjectName } from "./sqlObjects";

export interface HoveredWord {
  from: number;
  to: number;
  /** As written, schema prefix and quotes included. */
  text: string;
}

export interface ColumnLine {
  name: string;
  type: string;
  isPrimaryKey: boolean;
  /** `table.column` it references, when it is a foreign key. */
  references: string | null;
}

export interface TableSummary {
  title: string;
  columns: ColumnLine[];
  /** Columns left out to keep the tooltip short. */
  hiddenColumnCount: number;
}

const MAX_COLUMNS_SHOWN = 12;
const MAX_DEFAULT_SHOWN = 24;
const NAME_CHARACTER = /[\w$."`]/;

/** The (possibly qualified or quoted) name at `offset` in `text`, if any. */
export function wordAt(text: string, offset: number): HoveredWord | null {
  let from = offset;
  let to = offset;
  while (from > 0 && NAME_CHARACTER.test(text[from - 1])) from -= 1;
  while (to < text.length && NAME_CHARACTER.test(text[to])) to += 1;
  if (from === to) return null;
  return { from, to, text: text.slice(from, to) };
}

/** The table `word` names, matched like dependency links: last segment, any case. */
export function findHoveredTable(word: string, tables: TableInfo[]): TableInfo | undefined {
  const name = normalizeObjectName(word);
  return tables.find((table) => normalizeObjectName(table.name) === name);
}

const COMPACT_NUMBER = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** `≈ 1.2K rows`: the server's estimate, kept short; null without one. */
export function rowEstimateLabel(table: TableInfo): string | null {
  if (table.estimated_rows === undefined) return null;
  const rows = table.estimated_rows;
  return `≈ ${COMPACT_NUMBER.format(rows)} ${rows === 1 ? "row" : "rows"}`;
}

/** `char(2) = 'eu'`: the type, and the default kept short. */
function typeWithDefault(column: ColumnInfo): string {
  const type = column.data_type.toLowerCase();
  if (column.default === undefined) return type;
  const shownDefault =
    column.default.length > MAX_DEFAULT_SHOWN ? `${column.default.slice(0, MAX_DEFAULT_SHOWN - 1)}…` : column.default;
  return `${type} = ${shownDefault}`;
}

export function summarizeTable(table: TableInfo): TableSummary {
  const referenceOf = new Map(
    table.foreign_keys.map((foreignKey) => [foreignKey.column, `${foreignKey.to_table}.${foreignKey.to_column}`]),
  );
  const columns = table.columns.slice(0, MAX_COLUMNS_SHOWN).map((column) => ({
    name: column.name,
    type: typeWithDefault(column),
    isPrimaryKey: column.pk,
    references: referenceOf.get(column.name) ?? null,
  }));
  const kind = table.materialized ? "materialized view" : table.kind === "view" ? "view" : "table";
  const rowEstimate = rowEstimateLabel(table);
  return {
    title: `${table.name} · ${kind}, ${table.columns.length} column(s)${rowEstimate ? `, ${rowEstimate}` : ""}`,
    columns,
    hiddenColumnCount: table.columns.length - columns.length,
  };
}
