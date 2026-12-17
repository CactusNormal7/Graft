/**
 * Reading a SQL script statement by statement, without a full parser:
 * comments are dropped and quoted text is kept whole, so a `;` or `--`
 * inside a string never cuts a statement.
 *
 * Pure module: no React, no store, no Tauri.
 */

const QUOTE_CHARACTERS = new Set(["'", '"', "`"]);

/** The statements of `sql`, comments removed, trimmed, without their `;`. */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let statement = "";
  let index = 0;
  while (index < sql.length) {
    const character = sql[index];
    if (character === ";") {
      statements.push(statement);
      statement = "";
      index += 1;
      continue;
    }
    if (sql.startsWith("--", index)) {
      const lineEnd = sql.indexOf("\n", index);
      index = lineEnd === -1 ? sql.length : lineEnd;
      continue;
    }
    if (sql.startsWith("/*", index)) {
      const commentEnd = sql.indexOf("*/", index + 2);
      index = commentEnd === -1 ? sql.length : commentEnd + 2;
      statement += " ";
      continue;
    }
    if (QUOTE_CHARACTERS.has(character)) {
      const quoteEnd = sql.indexOf(character, index + 1);
      const end = quoteEnd === -1 ? sql.length : quoteEnd + 1;
      statement += sql.slice(index, end);
      index = end;
      continue;
    }
    statement += character;
    index += 1;
  }
  statements.push(statement);
  return statements.map((text) => text.trim()).filter((text) => text !== "");
}

/** The first statement of `sql`, or `""` when it holds none. */
export function firstStatement(sql: string): string {
  return splitStatements(sql)[0] ?? "";
}

/** Statements that only read, by their first word. Anything else may write. */
const READ_ONLY_VERBS = new Set(["select", "show", "describe", "desc", "explain", "values", "table", "pragma"]);
/** Data changes a `WITH` statement can end in. */
const DATA_CHANGING_VERB = /\b(insert|update|delete|merge)\b/i;
const QUOTED_TEXT = /'[^']*'|"[^"]*"|`[^`]*`/g;

/** True when running `sql` may change data or schema: anything but plain
 *  reads. Errs on the side of "may write", since it guards real databases. */
export function mayModifyDatabase(sql: string): boolean {
  return splitStatements(sql).some(statementMayWrite);
}

/** `EXPLAIN` and its options, up to the statement it explains. */
const EXPLAIN_PREFIX = /^explain\s*(\([^)]*\)\s*)?((analy[sz]e|verbose|buffers|costs|settings|wal|timing|summary)\s+)*/i;
const ANALYZE_OPTION = /\banaly[sz]e\b/i;

function statementMayWrite(statement: string): boolean {
  const verb = statement.match(/^\(*\s*(\w+)/)?.[1]?.toLowerCase();
  if (!verb) return false;
  if (verb === "with") return DATA_CHANGING_VERB.test(statement.replace(QUOTED_TEXT, ""));
  if (verb === "explain") return explainMayWrite(statement);
  return !READ_ONLY_VERBS.has(verb);
}

/** A plain EXPLAIN only plans; with ANALYZE it really runs the statement. */
function explainMayWrite(statement: string): boolean {
  const options = statement.match(EXPLAIN_PREFIX)?.[0] ?? "";
  if (!ANALYZE_OPTION.test(options)) return false;
  return statementMayWrite(statement.slice(options.length));
}
