/**
 * Tables a block names that neither the database nor the page knows: likely
 * a typo, flagged in the editor before anything runs.
 *
 * Like `sqlObjects.ts` this reads keyword patterns, not a parse tree, so it
 * stays quiet whenever it is unsure: a name inside a function call
 * (`EXTRACT(year FROM d)`), a CTE, a system catalog or a table function is
 * never flagged.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { normalizeObjectName } from "./sqlObjects";

export interface UnknownTable {
  /** Offsets of the name in the block's SQL. */
  from: number;
  to: number;
  name: string;
}

const IDENTIFIER = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z_][\w$]*))*`;
const TABLE_REFERENCE = new RegExp(String.raw`\b(from|join|into|update)\s+(?:only\s+)?(${IDENTIFIER})`, "gi");
const CTE_NAME = new RegExp(
  String.raw`(?:\bwith(?:\s+recursive)?|,)\s*(${IDENTIFIER})\s*(?:\([^)]*\)\s*)?as\s*\(`,
  "gi",
);
/** Words that end an UPDATE clause rather than name a table. */
const NOT_A_TABLE_BEFORE_UPDATE = new Set(["for", "key", "do", "on"]);
const NOT_A_TABLE = new Set(["select", "values", "set", "where", "lateral", "dual", "of", "nowait"]);
const SYSTEM_SCHEMAS = new Set(["information_schema", "pg_catalog", "mysql", "performance_schema", "sys"]);
const SYSTEM_TABLE_PREFIXES = ["pg_", "sqlite_"];

/** Unknown tables of `sql`, given every table name the page can see
 *  (normalized with `normalizeObjectName`). */
export function findUnknownTables(sql: string, knownTables: ReadonlySet<string>): UnknownTable[] {
  // Same length as `sql`: comments and string contents are blanked out.
  const code = stripCommentsKeepingOffsets(sql);
  const cteNames = new Set([...code.matchAll(CTE_NAME)].map((match) => normalizeObjectName(match[1])));
  const unknown: UnknownTable[] = [];
  for (const match of code.matchAll(TABLE_REFERENCE)) {
    const [whole, verb, rawName] = match;
    const from = match.index! + whole.length - rawName.length;
    const name = normalizeObjectName(rawName);
    if (knownTables.has(name) || cteNames.has(name) || NOT_A_TABLE.has(name)) continue;
    if (isSystemTable(rawName) || isFunctionCall(code, from + rawName.length)) continue;
    if (verb.toLowerCase() === "update" && NOT_A_TABLE_BEFORE_UPDATE.has(previousWord(code, match.index!))) continue;
    if (verb.toLowerCase() === "from" && isInsideFunctionCall(code, match.index!)) continue;
    unknown.push({ from, to: from + rawName.length, name });
  }
  return unknown;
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

function isSystemTable(rawName: string): boolean {
  const parts = rawName.split(".").map((part) =>
    part
      .trim()
      .replace(/^["`[]|["`\]]$/g, "")
      .toLowerCase(),
  );
  if (parts.length > 1 && SYSTEM_SCHEMAS.has(parts[0])) return true;
  const table = parts[parts.length - 1];
  return SYSTEM_TABLE_PREFIXES.some((prefix) => table.startsWith(prefix));
}

/** `FROM generate_series(1, 3)`: a table function, not a table. */
function isFunctionCall(code: string, afterName: number): boolean {
  return /^\s*\(/.test(code.slice(afterName));
}

function previousWord(code: string, index: number): string {
  return (/(\w+)\s*$/.exec(code.slice(0, index))?.[1] ?? "").toLowerCase();
}

/** True when FROM sits in parentheses that hold no SELECT before it, as in
 *  `EXTRACT(year FROM created_at)` or `TRIM(x FROM y)`. */
function isInsideFunctionCall(code: string, fromIndex: number): boolean {
  let depth = 0;
  for (let index = fromIndex - 1; index >= 0; index--) {
    const character = code[index];
    if (character === ")") depth += 1;
    if (character !== "(") continue;
    if (depth > 0) {
      depth -= 1;
      continue;
    }
    return !/\bselect\b/i.test(code.slice(index, fromIndex));
  }
  return false;
}
