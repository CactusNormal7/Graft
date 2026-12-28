/**
 * SQL for a result's rows: where they can be written back, and the pieces
 * every row statement shares (key condition, typed values).
 *
 * These statements touch real data, so the target must be unambiguous: the
 * result has to be read from exactly one table (see `resultSource`) and
 * include that table's full primary key. Anything less — a join, a computed
 * column, a table without a declared primary key — yields a reason instead of
 * a guess. The generated SQL is opened in a new block for review; nothing is
 * executed here.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { ColumnInfo, DbSchema, QueryResult, TableInfo } from "../types";
import type { DbEngine } from "./connections";
import type { AddedRow } from "./rowEdits";
import { findSourceTable, type SourcedResult } from "./resultSource";
import { quoteTableName, sqlEquals } from "./sqlFormat";
import type { Cell } from "./resultShape";

/** The table a result's rows can be written back to. */
export interface RowTarget {
  table: string;
  /** The table's column behind each result column. */
  columns: ColumnInfo[];
  /** Result column indexes forming the primary key (in key order). */
  keyIndexes: number[];
  /** Result column indexes of every key no two rows can share: the primary
   *  key and the unique indexes the result shows in full. */
  uniqueKeys: number[][];
  /** Foreign keys of the table to itself (`manager_id` → `id`). */
  selfReferences: SelfReference[];
  /** Single key the database assigns itself (rowid alias, serial,
   *  identity, AUTO_INCREMENT). */
  generatedKey: boolean;
  /** Dialect of the database the generated SQL will run on. */
  dialect: DbEngine;
}

/** Result column indexes of a foreign key and of the key it points at. */
export interface SelfReference {
  columnIndex: number;
  referencedIndex: number;
}

export type RowTargetResult =
  | { ok: true; target: RowTarget }
  | { ok: false; reason: string };

const lower = (s: string) => s.toLowerCase();

/** Resolve the single table a result's rows come from. */
export function resolveRowTarget(
  result: SourcedResult & Pick<QueryResult, "columns">,
  schema: DbSchema,
  dialect: DbEngine,
): RowTargetResult {
  const names = result.columns.map(lower);
  if (names.length === 0) return { ok: false, reason: "The result has no columns." };
  if (new Set(names).size !== names.length) {
    return { ok: false, reason: "The result has duplicate column names." };
  }
  const source = findSourceTable(result, schema, dialect);
  return source.ok ? targetFor(source.table, names, dialect) : source;
}

/** Types whose values the result only shows as `<16 bytes>`, or as text that
 *  may not be the stored bytes. */
const BINARY_TYPE = /blob|binary/i;

function targetFor(table: TableInfo, names: string[], dialect: DbEngine): RowTargetResult {
  const columns = names.map((name) => table.columns.find((column) => lower(column.name) === name));
  const unknownIndex = columns.indexOf(undefined);
  if (unknownIndex !== -1) {
    return { ok: false, reason: `"${names[unknownIndex]}" isn't a column of "${table.name}": refresh the schema.` };
  }
  const pk = table.columns.filter((c) => c.pk);
  if (pk.length === 0) {
    return { ok: false, reason: `"${table.name}" has no declared primary key.` };
  }
  const indexesOf = (columnNames: string[]) => columnNames.map((name) => names.indexOf(lower(name)));
  const keyIndexes = indexesOf(pk.map((c) => c.name));
  const key = pk.map((c) => c.name).join(", ");
  if (keyIndexes.some((i) => i < 0)) {
    return { ok: false, reason: `Select the primary key (${key}) to act on rows.` };
  }
  if (pk.some((c) => BINARY_TYPE.test(c.data_type))) {
    return { ok: false, reason: `The primary key (${key}) is binary: its rows can't be told apart from here.` };
  }
  const uniqueIndexes = (table.indexes ?? []).filter((index) => index.unique && !index.primary);
  const isShown = (indexes: number[]) => indexes.every((i) => i >= 0);
  // Schemas cached before `generated` existed only came from SQLite, where a
  // lone INTEGER PRIMARY KEY is the rowid.
  const isKeyGenerated = pk[0].generated ?? lower(pk[0].data_type) === "integer";
  return {
    ok: true,
    target: {
      table: table.name,
      columns: columns as ColumnInfo[],
      keyIndexes,
      uniqueKeys: [keyIndexes, ...uniqueIndexes.map((index) => indexesOf(index.columns)).filter(isShown)],
      selfReferences: selfReferencesOf(table, pk[0].name, names),
      generatedKey: pk.length === 1 && isKeyGenerated,
      dialect,
    },
  };
}

function selfReferencesOf(table: TableInfo, primaryKey: string, names: string[]): SelfReference[] {
  return table.foreign_keys
    .filter((foreignKey) => foreignKey.to_table === table.name)
    .map((foreignKey) => ({
      columnIndex: names.indexOf(lower(foreignKey.column)),
      // Left empty when the key points at the primary key implicitly.
      referencedIndex: names.indexOf(lower(foreignKey.to_column || primaryKey)),
    }))
    .filter(({ columnIndex, referencedIndex }) => columnIndex >= 0 && referencedIndex >= 0);
}

/** `WHERE` condition identifying `row` by its primary key. */
export function rowKeyCondition(target: RowTarget, row: Cell[], columns: string[]): string {
  return target.keyIndexes
    .map((i) => sqlEquals(columns[i], row[i], target.dialect))
    .join(" AND ");
}

export function isKeyColumn(target: RowTarget, columnIndex: number): boolean {
  return target.keyIndexes.includes(columnIndex);
}

/** Why a row can't be changed nor deleted: its key doesn't lead back to that
 *  row alone. Null when it does. */
export function rowRefusal(target: RowTarget, row: Cell[], opaqueColumns: ReadonlySet<number>): string | null {
  const nameOf = (columnIndex: number) => target.columns[columnIndex].name;
  // SQLite lets several rows of a table have no key.
  const nullKey = target.keyIndexes.find((columnIndex) => row[columnIndex] === null);
  if (nullKey !== undefined) {
    return `This row's key (${nameOf(nullKey)}) is NULL: nothing tells it from the other rows without a key.`;
  }
  const opaqueKey = target.keyIndexes.find((columnIndex) => opaqueColumns.has(columnIndex));
  if (opaqueKey !== undefined) {
    return `This row's key (${nameOf(opaqueKey)}) can't be read exactly: the result only shows a label for it.`;
  }
  return null;
}

/** Why a column takes no value at all; null when it does. */
export function columnRefusal(target: RowTarget, columnIndex: number): string | null {
  const { name, computed } = target.columns[columnIndex];
  return computed ? `The database computes "${name}" itself.` : null;
}

export const OPAQUE_VALUE = "Binary or special value: the result only shows a label for it.";

export function selectRowSql(target: RowTarget, row: Cell[], columns: string[]): string {
  return `SELECT * FROM ${quoteTableName(target.table, target.dialect)} WHERE ${rowKeyCondition(target, row, columns)};`;
}

const BOOLEAN_TYPE = /^(?:bool|tinyint\(1\))/i;
const BOOLEAN_TEXT = new Map([
  ["true", true],
  ["false", false],
]);
const NUMERIC_TYPE = /^(?:(?:tiny|small|medium|big)?int(?:eger)?\d?|real|float\d?|double|numeric|decimal)\b/i;
/** Digits a JavaScript number always holds; a longer number stays text, which
 *  the database reads without rounding. */
const MAX_EXACT_DIGITS = 15;

/** The value typed in a result cell: a number stays a number and a boolean a
 *  boolean when the text still reads as one, anything else is text (the
 *  database converts it). `original` is null in an empty or new cell. */
export function editedCellValue(text: string, original: Cell, dataType = ""): Cell {
  const isBooleanColumn = typeof original === "boolean" || BOOLEAN_TYPE.test(dataType);
  const typedBoolean = isBooleanColumn ? BOOLEAN_TEXT.get(text.trim().toLowerCase()) : undefined;
  if (typedBoolean !== undefined) return typedBoolean;
  const isNumericColumn = typeof original === "number" || NUMERIC_TYPE.test(dataType);
  if (isNumericColumn && isExactNumber(text)) return Number(text);
  // A text field only knows `\n`: give the value its own line endings back.
  const hasWindowsLineEndings = typeof original === "string" && original.includes("\r\n");
  return hasWindowsLineEndings ? text.replace(/\r?\n/g, "\r\n") : text;
}

function isExactNumber(text: string): boolean {
  const digitCount = text.replace(/\D/g, "").length;
  return text.trim() !== "" && digitCount <= MAX_EXACT_DIGITS && Number.isFinite(Number(text));
}

/** What an added row starts with when it copies `row`: everything but what
 *  the database assigns itself, and what the result only shows as a label. */
export function duplicatedCells(
  target: RowTarget,
  row: Cell[],
  opaqueColumns: ReadonlySet<number>,
): Omit<AddedRow, "id"> {
  const isAssigned = (columnIndex: number) =>
    target.columns[columnIndex].computed === true || (target.generatedKey && isKeyColumn(target, columnIndex));
  const givenColumns = row.map((_, columnIndex) => columnIndex).filter((columnIndex) => !isAssigned(columnIndex));
  return {
    values: Object.fromEntries(
      givenColumns
        .filter((columnIndex) => !opaqueColumns.has(columnIndex))
        .map((columnIndex) => [columnIndex, row[columnIndex]]),
    ),
    notCopiedColumns: givenColumns.filter((columnIndex) => opaqueColumns.has(columnIndex)),
  };
}
