/**
 * Where a failed statement went wrong, so the editor can underline it.
 * PostgreSQL reports a character position; SQLite and MySQL only name the
 * offending text in their message, so it is looked up in the SQL.
 *
 * Pure module: no React, no store, no Tauri.
 */

/** A span of the SQL, in JavaScript string indexes. */
export interface SqlErrorRange {
  from: number;
  to: number;
}

/** MySQL: "... for the right syntax to use near 'FORM t' at line 1". */
const MYSQL_NEAR = /near '([\s\S]*)' at line \d+/;
/** SQLite: `near "FORM": syntax error`. */
const SQLITE_NEAR = /near "([^"]+)": syntax error/;
/** Messages that name a missing object, on SQLite and MySQL. */
const NAMED_OBJECT_PATTERNS = [
  /no such (?:table|column|function): ([\w$.]+)/,
  /Unknown column '([^']+)'/,
  /Table '(?:[^'.]+\.)?([^']+)' doesn't exist/,
  /FUNCTION (?:[^ .]+\.)?([\w$]+) does not exist/,
];
/** An identifier, a number, or failing that a single non-space character. */
const TOKEN_AT_START = /^(?:[\w$]+|\S)/;

export function locateSqlError(sql: string, message: string, position: number | null): SqlErrorRange | null {
  if (position !== null) return tokenRangeAt(sql, codeUnitIndex(sql, position));

  const mysqlNear = MYSQL_NEAR.exec(message);
  if (mysqlNear) return locateMysqlSnippet(sql, mysqlNear[1]);

  const sqliteNear = SQLITE_NEAR.exec(message);
  if (sqliteNear) return locateWord(sql, sqliteNear[1]);

  for (const pattern of NAMED_OBJECT_PATTERNS) {
    const named = pattern.exec(message);
    if (named) return locateWord(sql, named[1]);
  }
  return null;
}

/** 1-based line of `index` in `sql`, for the "Line 3" label. */
export function lineNumberAt(sql: string, index: number): number {
  return sql.slice(0, index).split("\n").length;
}

/** PostgreSQL counts characters; JavaScript indexes count UTF-16 units. */
function codeUnitIndex(sql: string, characterOffset: number): number {
  const characters = Array.from(sql);
  return characters.slice(0, characterOffset).join("").length;
}

function tokenRangeAt(sql: string, index: number): SqlErrorRange | null {
  if (index < 0 || index > sql.length) return null;
  if (index === sql.length) return endOfInput(sql);
  const token = TOKEN_AT_START.exec(sql.slice(index));
  return { from: index, to: index + (token ? token[0].length : 1) };
}

/** MySQL quotes the rest of the statement from the error on (cut after 80
 *  characters); an empty quote means the statement ended too early. */
function locateMysqlSnippet(sql: string, snippet: string): SqlErrorRange | null {
  if (snippet === "") return endOfInput(sql);
  const index = sql.indexOf(snippet);
  return index < 0 ? null : tokenRangeAt(sql, index);
}

/** First whole-word, case-insensitive occurrence of `word`. */
function locateWord(sql: string, word: string): SqlErrorRange | null {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "i").exec(sql);
  return match ? { from: match.index, to: match.index + word.length } : null;
}

/** The last non-space character: where an unfinished statement stops. */
function endOfInput(sql: string): SqlErrorRange | null {
  const end = sql.trimEnd().length;
  return end === 0 ? null : { from: end - 1, to: end };
}
