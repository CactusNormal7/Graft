/**
 * SQL for row-level actions on a result (UPDATE / DELETE / duplicate / open).
 *
 * These statements touch real data, so the target must be unambiguous: the
 * result has to map to exactly one table (every result column belongs to it)
 * and include that table's full primary key. Anything less — a join, a
 * computed column, a table without a declared primary key — yields a reason
 * instead of a guess. The generated SQL is opened in a new block for review;
 * nothing is executed here.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbSchema, TableInfo } from "../types";
import type { DbEngine } from "./connections";
import { insertSql, quoteIdent, quoteTableName, sqlEquals, sqlLiteral } from "./sqlFormat";
import type { Cell } from "./resultShape";

/** The table a result's rows can be written back to. */
export interface RowTarget {
  table: string;
  /** Result column indexes forming the primary key (in key order). */
  keyIndexes: number[];
  /** Single key the database assigns itself (rowid alias, serial,
   *  identity, AUTO_INCREMENT). */
  generatedKey: boolean;
  /** Dialect of the database the generated SQL will run on. */
  dialect: DbEngine;
}

export type RowTargetResult =
  | { ok: true; target: RowTarget }
  | { ok: false; reason: string };

const lower = (s: string) => s.toLowerCase();

/** Resolve the single table `columns` (a result's columns) come from. */
export function resolveRowTarget(
  columns: string[],
  schema: DbSchema,
  dialect: DbEngine,
): RowTargetResult {
  if (columns.length === 0) return { ok: false, reason: "The result has no columns." };
  const names = columns.map(lower);
  if (new Set(names).size !== names.length) {
    return { ok: false, reason: "The result has duplicate column names." };
  }

  const candidates = schema.filter(
    (t) =>
      t.kind === "table" &&
      names.every((n) => t.columns.some((c) => lower(c.name) === n)),
  );
  if (candidates.length === 0) {
    return { ok: false, reason: "The result doesn't map to a single table." };
  }
  // Several tables can contain the selected columns; prefer the one with
  // exactly these columns, and refuse to guess between equals.
  const exact = candidates.filter((t) => t.columns.length === columns.length);
  const pool = exact.length > 0 ? exact : candidates;
  if (pool.length > 1) {
    const list = pool.map((t) => t.name).join(", ");
    return { ok: false, reason: `Ambiguous target table (${list}).` };
  }
  return targetFor(pool[0], names, dialect);
}

function targetFor(table: TableInfo, names: string[], dialect: DbEngine): RowTargetResult {
  const pk = table.columns.filter((c) => c.pk);
  if (pk.length === 0) {
    return { ok: false, reason: `"${table.name}" has no declared primary key.` };
  }
  const keyIndexes = pk.map((c) => names.indexOf(lower(c.name)));
  if (keyIndexes.some((i) => i < 0)) {
    const key = pk.map((c) => c.name).join(", ");
    return { ok: false, reason: `Select the primary key (${key}) to act on rows.` };
  }
  // Schemas cached before `generated` existed only came from SQLite, where a
  // lone INTEGER PRIMARY KEY is the rowid.
  const isKeyGenerated = pk[0].generated ?? lower(pk[0].data_type) === "integer";
  const generatedKey = pk.length === 1 && isKeyGenerated;
  return { ok: true, target: { table: table.name, keyIndexes, generatedKey, dialect } };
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

const REVIEW = "-- Generated from a result row: review before running.\n";

export function selectRowSql(target: RowTarget, row: Cell[], columns: string[]): string {
  return `SELECT * FROM ${quoteTableName(target.table, target.dialect)} WHERE ${rowKeyCondition(target, row, columns)};`;
}

export function updateCellSql(
  target: RowTarget,
  row: Cell[],
  columns: string[],
  columnIndex: number,
  value: Cell,
): string {
  return (
    REVIEW +
    `UPDATE ${quoteTableName(target.table, target.dialect)} ` +
    `SET ${quoteIdent(columns[columnIndex], target.dialect)} = ${sqlLiteral(value, target.dialect)}` +
    ` WHERE ${rowKeyCondition(target, row, columns)};\n`
  );
}

/** The value typed in a result cell: a number stays a number when the text
 *  still reads as one, anything else is text (the database converts it). */
export function editedCellValue(text: string, original: Cell): Cell {
  const isNumeric = text.trim() !== "" && Number.isFinite(Number(text));
  return typeof original === "number" && isNumeric ? Number(text) : text;
}

export function deleteRowSql(target: RowTarget, row: Cell[], columns: string[]): string {
  return (
    REVIEW +
    `DELETE FROM ${quoteTableName(target.table, target.dialect)} WHERE ${rowKeyCondition(target, row, columns)};\n`
  );
}

/** INSERT of a copy of `row`. A generated key is left out so the database
 *  assigns a fresh one; any other key is kept and must be edited by hand. */
export function duplicateRowSql(target: RowTarget, row: Cell[], columns: string[]): string {
  const keep = columns
    .map((_, i) => i)
    .filter((i) => !(target.generatedKey && isKeyColumn(target, i)));
  const note = target.generatedKey
    ? ""
    : "-- The primary key is copied as-is: change it before running.\n";
  const insert = insertSql(
    target.table,
    keep.map((i) => columns[i]),
    keep.map((i) => sqlLiteral(row[i], target.dialect)),
    target.dialect,
  );
  return REVIEW + note + insert + "\n";
}
