/**
 * Cutting SQL into tokens, the way the three engines read it: comments
 * (`--` lines and block comments, nested as PostgreSQL allows), string
 * literals with their escapes (`''`, `E'\''`), quoted identifiers (`"…"`,
 * `` `…` ``, `[…]`) and PostgreSQL dollar quotes. MySQL's `#` comments are
 * left out: `#` is also a PostgreSQL operator.
 *
 * A dollar-quoted body (`AS $$ … $$`) is code almost every time (a routine,
 * a `DO` block), so its tokens are emitted in place, as if unquoted: the
 * analysis then sees what the routine reads.
 *
 * Never throws: an unterminated quote or comment runs to the end of the text.
 *
 * Pure module: no React, no store, no Tauri.
 */

export type SqlTokenKind = "word" | "quotedIdentifier" | "string" | "number" | "punctuation" | "parameter";

export interface SqlToken {
  kind: SqlTokenKind;
  /** For a word: lowercase. For a quoted identifier or a string: the content,
   *  unquoted and unescaped. Otherwise the text as written. */
  value: string;
  /** Offsets in the text given to `tokenizeSql`. */
  from: number;
  to: number;
}

const IDENTIFIER_START = /[A-Za-z_\u0080-\uffff]/;
const IDENTIFIER_PART = /[\w$\u0080-\uffff]/;
const DIGIT = /[0-9]/;
const WHITESPACE = /\s/;
/** `$$` or `$tag$` at the start of the text. */
const DOLLAR_QUOTE_TAG = /^\$(?:[A-Za-z_][\w]*)?\$/;
/** `$1`, `:name`, `?`, `@variable`: placeholders and session variables. */
const PARAMETER = /^(?:\$\d+|:[A-Za-z_]\w*|\?\d*|@@?[\w.$]+)/;

const CLOSING_IDENTIFIER_QUOTE: Record<string, string> = { '"': '"', "`": "`", "[": "]" };

export function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  readTokensInto(tokens, sql, 0, sql.length);
  return tokens;
}

function readTokensInto(tokens: SqlToken[], sql: string, start: number, end: number): void {
  let index = start;
  while (index < end) {
    const character = sql[index];
    if (WHITESPACE.test(character)) {
      index += 1;
    } else if (sql.startsWith("--", index)) {
      index = lineEnd(sql, index, end);
    } else if (sql.startsWith("/*", index)) {
      index = blockCommentEnd(sql, index, end);
    } else if (character === "'" || isEscapeStringStart(sql, index)) {
      index = readString(tokens, sql, index, end);
    } else if (character in CLOSING_IDENTIFIER_QUOTE) {
      index = readQuotedIdentifier(tokens, sql, index, end);
    } else if (character === "$" && DOLLAR_QUOTE_TAG.test(sql.slice(index, end))) {
      index = readDollarQuoted(tokens, sql, index, end);
    } else if (IDENTIFIER_START.test(character)) {
      index = readWord(tokens, sql, index, end);
    } else if (DIGIT.test(character)) {
      index = readNumber(tokens, sql, index, end);
    } else {
      index = readParameterOrPunctuation(tokens, sql, index, end);
    }
  }
}

function lineEnd(sql: string, index: number, end: number): number {
  const newline = sql.indexOf("\n", index);
  return newline === -1 || newline > end ? end : newline + 1;
}

/** PostgreSQL nests block comments; the other engines never see nested ones. */
function blockCommentEnd(sql: string, index: number, end: number): number {
  let depth = 0;
  let position = index;
  while (position < end) {
    if (sql.startsWith("/*", position)) {
      depth += 1;
      position += 2;
    } else if (sql.startsWith("*/", position)) {
      depth -= 1;
      position += 2;
      if (depth === 0) return position;
    } else {
      position += 1;
    }
  }
  return end;
}

/** `E'…'`: PostgreSQL's string with backslash escapes. */
function isEscapeStringStart(sql: string, index: number): boolean {
  return (sql[index] === "E" || sql[index] === "e") && sql[index + 1] === "'" && !isWordBefore(sql, index);
}

function isWordBefore(sql: string, index: number): boolean {
  return index > 0 && IDENTIFIER_PART.test(sql[index - 1]);
}

function readString(tokens: SqlToken[], sql: string, start: number, end: number): number {
  const hasBackslashEscapes = sql[start] !== "'";
  let position = hasBackslashEscapes ? start + 2 : start + 1;
  let value = "";
  while (position < end) {
    const character = sql[position];
    if (hasBackslashEscapes && character === "\\") {
      value += sql[position + 1] ?? "";
      position += 2;
    } else if (character === "'" && sql[position + 1] === "'") {
      value += "'";
      position += 2;
    } else if (character === "'") {
      position += 1;
      break;
    } else {
      value += character;
      position += 1;
    }
  }
  tokens.push({ kind: "string", value, from: start, to: Math.min(position, end) });
  return Math.min(position, end);
}

function readQuotedIdentifier(tokens: SqlToken[], sql: string, start: number, end: number): number {
  const closing = CLOSING_IDENTIFIER_QUOTE[sql[start]];
  let position = start + 1;
  let value = "";
  while (position < end) {
    if (sql[position] === closing && sql[position + 1] === closing && closing !== "]") {
      value += closing;
      position += 2;
    } else if (sql[position] === closing) {
      position += 1;
      break;
    } else {
      value += sql[position];
      position += 1;
    }
  }
  tokens.push({ kind: "quotedIdentifier", value, from: start, to: Math.min(position, end) });
  return Math.min(position, end);
}

function readDollarQuoted(tokens: SqlToken[], sql: string, start: number, end: number): number {
  const tag = sql.slice(start, end).match(DOLLAR_QUOTE_TAG)![0];
  const bodyStart = start + tag.length;
  const closing = sql.indexOf(tag, bodyStart);
  const bodyEnd = closing === -1 || closing > end ? end : closing;
  readTokensInto(tokens, sql, bodyStart, bodyEnd);
  return closing === -1 || closing > end ? end : closing + tag.length;
}

function readWord(tokens: SqlToken[], sql: string, start: number, end: number): number {
  let position = start + 1;
  while (position < end && IDENTIFIER_PART.test(sql[position])) position += 1;
  tokens.push({ kind: "word", value: sql.slice(start, position).toLowerCase(), from: start, to: position });
  return position;
}

function readNumber(tokens: SqlToken[], sql: string, start: number, end: number): number {
  let position = start + 1;
  while (position < end && /[\w.]/.test(sql[position])) position += 1;
  tokens.push({ kind: "number", value: sql.slice(start, position), from: start, to: position });
  return position;
}

function readParameterOrPunctuation(tokens: SqlToken[], sql: string, start: number, end: number): number {
  const isCast = sql.startsWith("::", start) || sql[start - 1] === ":";
  const parameter = isWordBefore(sql, start) || isCast ? null : sql.slice(start, end).match(PARAMETER);
  if (parameter) {
    const to = start + parameter[0].length;
    tokens.push({ kind: "parameter", value: parameter[0], from: start, to });
    return to;
  }
  tokens.push({ kind: "punctuation", value: sql[start], from: start, to: start + 1 });
  return start + 1;
}
