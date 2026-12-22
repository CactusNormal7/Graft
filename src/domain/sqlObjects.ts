/**
 * Lightweight static analysis of a block's SQL: which database objects it
 * creates, and which ones it reads or modifies.
 *
 * This is deliberately not a parser. It strips comments and string literals,
 * then looks for the handful of keyword patterns that name an object
 * (`CREATE TABLE x`, `FROM x`, `JOIN x`, `INSERT INTO x`, `REFERENCES x`…).
 * It is good enough to draw dependency links between blocks; it never decides
 * anything that touches the database.
 *
 * Pure module: no React, no store, no Tauri.
 */

export interface SqlObjects {
  /** Objects created by the SQL (tables, views, indexes, triggers, routines). */
  creates: string[];
  /** Objects the SQL reads or modifies, excluding the ones it creates itself. */
  uses: string[];
  /** Routines the SQL may call (`name(…)`, `CALL name`), excluding the ones
   *  it creates. Built-ins (`count`…) and keywords before a parenthesis are
   *  in there too: only the names some block creates end up mattering. */
  calls: string[];
}

/** An identifier, optionally schema-qualified, in any of the usual quotings. */
const IDENTIFIER = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z_][\w$]*))*`;

const CREATE_PATTERN = new RegExp(
  String.raw`\bcreate\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:unique\s+)?(?:materialized\s+)?` +
    String.raw`(?:table|view|index|trigger|procedure|function)\s+(?:if\s+not\s+exists\s+)?(${IDENTIFIER})`,
  "gi",
);

const USE_PATTERN = new RegExp(
  String.raw`\b(?:from|join|into|update|references|alter\s+table|drop\s+(?:table|view)(?:\s+if\s+exists)?|truncate(?:\s+table)?)\s+(?:only\s+)?(${IDENTIFIER})`,
  "gi",
);

/** `CREATE INDEX … ON table` / `CREATE TRIGGER … ON table`: the `ON` target. */
const INDEX_OR_TRIGGER_TARGET = new RegExp(
  String.raw`\bcreate\s+(?:unique\s+)?(?:index|trigger)\b[^;]*?\bon\s+(${IDENTIFIER})`,
  "gi",
);

/** `name(…)` or `CALL name`: a routine call (or a column list, harmlessly). */
const ROUTINE_CALL = new RegExp(String.raw`(?:\bcall\s+(${IDENTIFIER})|(${IDENTIFIER})\s*\()`, "gi");

/** `FROM a, b c, d` — the extra tables of a comma-separated FROM list. */
const FROM_LIST = new RegExp(
  String.raw`\bfrom\s+(${IDENTIFIER}(?:\s+(?:as\s+)?[A-Za-z_]\w*)?(?:\s*,\s*${IDENTIFIER}(?:\s+(?:as\s+)?[A-Za-z_]\w*)?)+)`,
  "gi",
);

/** Words that can follow FROM/INTO/UPDATE without being a table name. */
const NOT_AN_OBJECT = new Set([
  "select",
  "values",
  "set",
  "where",
  "lateral",
  "unnest",
  "json_each",
  "json_tree",
  "generate_series",
  "dual",
]);

/** Remove comments and the content of string literals, keeping offsets sane. */
export function stripCommentsAndStrings(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/'(?:[^']|'')*'/g, "''");
}

/** Canonical form used to match names across blocks: unquoted, last segment
 *  (schema prefix dropped), lowercase. */
export function normalizeObjectName(rawName: string): string {
  const lastSegment = rawName.split(".").pop() ?? rawName;
  return lastSegment.trim().replace(/^["`[]|["`\]]$/g, "").toLowerCase();
}

function collectNames(sql: string, pattern: RegExp): string[] {
  return [...sql.matchAll(pattern)].map((match) => normalizeObjectName(match[1]));
}

function collectRoutineCalls(sql: string): string[] {
  return [...sql.matchAll(ROUTINE_CALL)].map((match) => normalizeObjectName(match[1] ?? match[2]));
}

function collectFromListNames(sql: string): string[] {
  return [...sql.matchAll(FROM_LIST)].flatMap((match) =>
    match[1].split(",").map((entry) => normalizeObjectName(entry.trim().split(/\s+/)[0])),
  );
}

function unique(names: string[]): string[] {
  return [...new Set(names.filter((name) => name && !NOT_AN_OBJECT.has(name)))];
}

export function analyzeSqlObjects(sql: string): SqlObjects {
  const code = stripCommentsAndStrings(sql);
  const creates = unique(collectNames(code, CREATE_PATTERN));
  const createdHere = new Set(creates);
  const uses = unique([
    ...collectNames(code, USE_PATTERN),
    ...collectNames(code, INDEX_OR_TRIGGER_TARGET),
    ...collectFromListNames(code),
  ]).filter((name) => !createdHere.has(name));
  const calls = unique(collectRoutineCalls(code)).filter((name) => !createdHere.has(name));
  return { creates, uses, calls };
}
