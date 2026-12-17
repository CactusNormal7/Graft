/**
 * Qualified columns (`orders.totl`, `o.totl`) that the table they point at
 * does not have: flagged in the editor before anything runs.
 *
 * Only `qualifier.column` is checked, and only when the qualifier is a
 * database table or an alias of one: an unqualified column could belong to
 * any table of the query, so it is never guessed at.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { TableInfo } from "../types";
import { normalizeObjectName } from "./sqlObjects";
import { stripCommentsKeepingOffsets } from "./unknownTables";

export interface UnknownColumn {
  from: number;
  to: number;
  column: string;
  table: string;
}

const IDENTIFIER = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|[A-Za-z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|\x60[^\x60]+\x60|[A-Za-z_][\w$]*))*`;
const TABLE_WITH_ALIAS = new RegExp(
  String.raw`\b(?:from|join|update)\s+(?:only\s+)?(${IDENTIFIER})(?:\s+(?:as\s+)?([A-Za-z_]\w*))?`,
  "gi",
);
/** `a.b` not part of a longer dotted name nor a function call. The first
 *  group is the character before (no lookbehind: older macOS webviews lack it). */
const QUALIFIED_COLUMN = /(^|[^\w$."`])([A-Za-z_]\w*)\.([A-Za-z_]\w*)(?![\w$."`]|\s*\()/g;
/** Words that can follow a table name without being its alias. */
const NOT_AN_ALIAS = new Set([
  "where",
  "join",
  "inner",
  "left",
  "right",
  "full",
  "cross",
  "natural",
  "on",
  "using",
  "set",
  "group",
  "order",
  "limit",
  "offset",
  "having",
  "union",
  "except",
  "intersect",
  "window",
  "returning",
  "values",
  "default",
  "for",
  "lateral",
  "as",
  "select",
  "outer",
]);

export function findUnknownColumns(sql: string, tables: TableInfo[]): UnknownColumn[] {
  if (tables.length === 0) return [];
  const code = stripCommentsKeepingOffsets(sql);
  const tableByName = new Map(tables.map((table) => [normalizeObjectName(table.name), table]));
  const tableByQualifier = qualifierTargets(code, tableByName);
  const unknown: UnknownColumn[] = [];
  for (const match of code.matchAll(QUALIFIED_COLUMN)) {
    const [, before, qualifier, column] = match;
    const table = tableByQualifier.get(qualifier.toLowerCase());
    if (!table) continue;
    const hasColumn = table.columns.some((candidate) => candidate.name.toLowerCase() === column.toLowerCase());
    if (hasColumn) continue;
    const from = match.index! + before.length + qualifier.length + 1;
    unknown.push({ from, to: from + column.length, column, table: table.name });
  }
  return unknown;
}

/** Each qualifier usable in the SQL (table name or alias) → its table. An
 *  alias given to two different tables is ambiguous and left out. */
function qualifierTargets(code: string, tableByName: Map<string, TableInfo>): Map<string, TableInfo> {
  const targets = new Map<string, TableInfo | null>();
  const assign = (qualifier: string, table: TableInfo) => {
    const existing = targets.get(qualifier);
    targets.set(qualifier, existing === undefined || existing === table ? table : null);
  };
  for (const match of code.matchAll(TABLE_WITH_ALIAS)) {
    const table = tableByName.get(normalizeObjectName(match[1]));
    if (!table) continue;
    assign(normalizeObjectName(match[1]), table);
    const alias = match[2]?.toLowerCase();
    if (alias && !NOT_AN_ALIAS.has(alias)) assign(alias, table);
  }
  return new Map([...targets].filter((entry): entry is [string, TableInfo] => entry[1] !== null));
}
