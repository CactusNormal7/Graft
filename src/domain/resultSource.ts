/**
 * Which table a result's rows were read from, according to the SQL that
 * produced it. Column names alone can't tell: `SELECT r.id, u.name FROM
 * reviews r JOIN users u …` looks exactly like rows of `users`, and writing
 * them back would change the wrong ones.
 *
 * Reads the tokens of `sqlLexer`, and answers with a reason whenever the
 * statement is anything but a plain read of one table's own columns.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbSchema, QueryResult, ResultSource, TableInfo } from "../types";
import type { DbEngine } from "./connections";
import { tokenizeSql, type SqlToken } from "./sqlLexer";

export type SourceTable = { ok: true; table: TableInfo } | { ok: false; reason: string };

/** What finding the source of a result takes. */
export type SourcedResult = Pick<QueryResult, "statement_results" | "shown_statement_result"> & {
  source?: Pick<ResultSource, "sql">;
};

const refused = (reason: string): SourceTable => ({ ok: false, reason });

export function findSourceTable(result: SourcedResult, schema: DbSchema, dialect: DbEngine): SourceTable {
  if (!result.source) return refused("The query behind this result is unknown.");
  const statement = statementBehind(result, result.source.sql);
  if (!statement) return refused("Can't tell which statement returned these rows: run it on its own.");
  return tableReadBy(statement, result.source.sql, schema, dialect);
}

// ---------------------------------------------------------------------------
// The statement behind a result set
// ---------------------------------------------------------------------------

/** Statements known to return no rows, by their first word. */
const SILENT_VERBS = new Set(
  ("alter analyze begin comment commit create delete drop end grant insert lock release replace reset revoke " +
    "rollback savepoint set start truncate update use vacuum").split(" "),
);

function returnsNoRows(statement: SqlToken[]): boolean {
  return SILENT_VERBS.has(statement[0].value) && !statement.some((token) => isWord(token, "returning"));
}

/** The statement that returned the result set shown; null when the script's
 *  statements and its result sets don't match one to one (a SELECT without
 *  rows leaves no result set). */
function statementBehind(result: SourcedResult, sql: string): SqlToken[] | null {
  const statements = splitAt(tokenizeSql(sql), ";").filter((tokens) => tokens.length > 0);
  if (statements.length === 1) return statements[0];
  const readers = statements.filter((statement) => !returnsNoRows(statement));
  const resultSetCount = result.statement_results?.length ?? 1;
  if (readers.length !== resultSetCount) return null;
  return readers[result.shown_statement_result ?? resultSetCount - 1];
}

// ---------------------------------------------------------------------------
// The table a statement reads
// ---------------------------------------------------------------------------

const JOINED = "The result joins several tables.";
const COMBINED = "The query combines several SELECTs.";
const GROUPED = "The query groups rows: a result row isn't a table row.";

/** Words outside parentheses that rule a statement out, and why. */
const REFUSED_CLAUSES = new Map([
  ["join", JOINED],
  ["straight_join", JOINED],
  ["group", GROUPED],
  ["having", GROUPED],
  ["union", COMBINED],
  ["intersect", COMBINED],
  ["except", COMBINED],
]);

/** Words that end the `FROM` clause. */
const AFTER_FROM = new Set("where order limit offset fetch for window into qualify".split(" "));

function tableReadBy(statement: SqlToken[], sql: string, schema: DbSchema, dialect: DbEngine): SourceTable {
  if (!isWord(statement[0], "select")) return refused("Only the rows of a plain SELECT can be edited.");
  const depths = parenthesisDepths(statement);
  const isOutside = (index: number) => depths[index] === 0;

  for (const [index, token] of statement.entries()) {
    const clauseRefusal = token.kind === "word" && isOutside(index) ? REFUSED_CLAUSES.get(token.value) : undefined;
    if (clauseRefusal) return refused(clauseRefusal);
  }

  const fromIndex = statement.findIndex((token, index) => isOutside(index) && isWord(token, "from"));
  if (fromIndex === -1) return refused("The query reads no table.");
  const nextClause = statement.findIndex(
    (token, index) => index > fromIndex && isOutside(index) && token.kind === "word" && AFTER_FROM.has(token.value),
  );
  const fromClause = statement.slice(fromIndex + 1, nextClause === -1 ? undefined : nextClause);
  if (splitAt(fromClause, ",").length > 1) return refused(JOINED);

  const source = findTable(fromClause, sql, schema, dialect);
  if (!source.ok) return source;
  const computedColumn = splitAt(withoutDistinct(statement.slice(1, fromIndex)), ",").find(
    (expression) => !isPlainColumn(expression),
  );
  if (computedColumn) {
    const text = sql.slice(computedColumn[0]?.from, computedColumn[computedColumn.length - 1]?.to);
    return refused(`"${text}" is computed or renamed by the query.`);
  }
  return source;
}

function findTable(fromClause: SqlToken[], sql: string, schema: DbSchema, dialect: DbEngine): SourceTable {
  const name = isWord(fromClause[0], "only") ? fromClause.slice(1) : fromClause;
  if (!isName(name[0])) return refused("The query reads a subquery, not a table.");
  const isQualified = isPunctuation(name[1], ".");
  const tableToken = isQualified ? name[2] : name[0];
  if (!isName(tableToken)) return refused("The query's table can't be read.");
  if (isPunctuation(name[isQualified ? 3 : 1], "(")) return refused("The query reads a function, not a table.");

  // PostgreSQL folds unquoted names to lowercase, which is how the lexer gives them.
  const written = (token: SqlToken) =>
    token.kind === "word" && dialect !== "postgres" ? sql.slice(token.from, token.to) : token.value;
  const tableName = written(tableToken);
  const sameName = schema.filter((table) => {
    const isInNamedSchema = isQualified ? table.schema === written(name[0]) : !isNamedWithSchema(table);
    return isInNamedSchema && bareName(table).toLowerCase() === tableName.toLowerCase();
  });
  const exact = sameName.find((table) => bareName(table) === tableName);
  const table = exact ?? (dialect === "postgres" ? undefined : sameName[0]);
  if (!table && isQualified && dialect !== "postgres") {
    return refused(`Write "${tableName}" without its database name to edit its rows.`);
  }
  if (!table) return refused(`The explorer doesn't know the table "${tableName}": refresh the schema.`);
  if (table.kind !== "table") return refused(`"${table.name}" is a view: edit the table it reads.`);
  return { ok: true, table };
}

/** Whether the explorer names it `schema.table` (outside the search_path). */
function isNamedWithSchema(table: TableInfo): boolean {
  return table.schema !== undefined && table.name.startsWith(`${table.schema}.`);
}

function bareName(table: TableInfo): string {
  return isNamedWithSchema(table) ? table.name.slice(table.schema!.length + 1) : table.name;
}

/** `SELECT DISTINCT a, b` reads the same columns as `SELECT a, b`. */
function withoutDistinct(selectList: SqlToken[]): SqlToken[] {
  const hasDistinct = isWord(selectList[0], "distinct") || isWord(selectList[0], "all");
  return hasDistinct && !isWord(selectList[1], "on") ? selectList.slice(1) : selectList;
}

/** `*`, `t.*`, `column`, `t.column`, or a column given its own name again. */
function isPlainColumn(expression: SqlToken[]): boolean {
  const lastDot = expression.map((token) => isPunctuation(token, ".")).lastIndexOf(true);
  const qualifiers = expression.slice(0, lastDot + 1);
  const isQualifierList = qualifiers.every((token, index) =>
    index % 2 === 0 ? isName(token) : isPunctuation(token, "."),
  );
  if (!isQualifierList) return false;
  const [column, ...alias] = expression.slice(lastDot + 1);
  if (alias.length === 0) return isPunctuation(column, "*") || isName(column);
  const aliasName = isWord(alias[0], "as") ? alias.slice(1) : alias;
  return isName(column) && aliasName.length === 1 && isName(aliasName[0]) && aliasName[0].value === column.value;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** How many parentheses each token is inside of (the parentheses themselves included). */
function parenthesisDepths(tokens: SqlToken[]): number[] {
  let depth = 0;
  return tokens.map((token) => {
    if (isPunctuation(token, "(")) depth += 1;
    const depthHere = depth;
    if (isPunctuation(token, ")")) depth -= 1;
    return depthHere;
  });
}

/** The tokens cut at each `separator` outside parentheses. */
function splitAt(tokens: SqlToken[], separator: string): SqlToken[][] {
  const depths = parenthesisDepths(tokens);
  const pieces: SqlToken[][] = [[]];
  tokens.forEach((token, index) => {
    if (depths[index] === 0 && isPunctuation(token, separator)) pieces.push([]);
    else pieces[pieces.length - 1].push(token);
  });
  return pieces;
}

function isWord(token: SqlToken | undefined, word: string): boolean {
  return token?.kind === "word" && token.value === word;
}

function isName(token: SqlToken | undefined): token is SqlToken {
  return token?.kind === "word" || token?.kind === "quotedIdentifier";
}

function isPunctuation(token: SqlToken | undefined, character: string): boolean {
  return token?.kind === "punctuation" && token.value === character;
}
