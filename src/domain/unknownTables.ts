/**
 * Tables a block names that neither the database nor the page knows: likely
 * a typo, flagged in the editor before anything runs.
 *
 * The table positions come from the same token analysis as the dependency
 * links (`sqlObjects.ts`): CTEs, `EXTRACT(year FROM d)`, table functions and
 * `FOR UPDATE` are never taken for tables. System catalogs are never flagged.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { findTableReferences } from "./sqlObjects";

export interface UnknownTable {
  /** Offsets of the name in the block's SQL. */
  from: number;
  to: number;
  name: string;
}

const SYSTEM_SCHEMAS = new Set(["information_schema", "pg_catalog", "mysql", "performance_schema", "sys"]);
const SYSTEM_TABLE_PREFIXES = ["pg_", "sqlite_"];

/** Unknown tables of `sql`, given every table name the page can see
 *  (normalized with `normalizeObjectName`). */
export function findUnknownTables(sql: string, knownTables: ReadonlySet<string>): UnknownTable[] {
  return findTableReferences(sql)
    .filter((reference) => !knownTables.has(reference.name) && !isSystemTable(reference.name, reference.qualifier))
    .map(({ from, to, name }) => ({ from, to, name }));
}

function isSystemTable(table: string, schema: string | null): boolean {
  if (schema !== null && SYSTEM_SCHEMAS.has(schema)) return true;
  return SYSTEM_TABLE_PREFIXES.some((prefix) => table.startsWith(prefix));
}

/** Comments and string contents turned into spaces, so every offset still
 *  points at the same character of the block's SQL. */
export function stripCommentsKeepingOffsets(sql: string): string {
  const blank = (text: string) => text.replace(/[^\n]/g, " ");
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/--[^\n]*/g, blank)
    .replace(/'(?:[^']|'')*'/g, (literal) => `'${blank(literal.slice(1, -1))}'`);
}
