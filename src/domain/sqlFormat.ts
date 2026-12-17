/** SQL literal / identifier formatting, shared by the result views, the store
 *  and the INSERT generator so escaping rules live in exactly one place.
 *  Every function takes the dialect of the project's database: generated SQL
 *  must run as written on SQLite, PostgreSQL and MySQL alike. */
import type { DbEngine } from "./connections";

export type SqlValue = string | number | boolean | null | undefined;

/** Quote an identifier: backticks on MySQL, double quotes elsewhere. */
export function quoteIdent(name: string, dialect: DbEngine): string {
  if (dialect === "mysql") return `\`${name.replace(/`/g, "``")}\``;
  return `"${name.replace(/"/g, '""')}"`;
}

/** Quote a table name as introspected. On PostgreSQL a relation outside the
 *  search_path is named `schema.table`: each part is quoted on its own. */
export function quoteTableName(name: string, dialect: DbEngine): string {
  const schemaSeparator = name.indexOf(".");
  if (dialect !== "postgres" || schemaSeparator < 0) return quoteIdent(name, dialect);
  const schema = name.slice(0, schemaSeparator);
  const table = name.slice(schemaSeparator + 1);
  return `${quoteIdent(schema, dialect)}.${quoteIdent(table, dialect)}`;
}

/** Render a value as a SQL literal. Single quotes are doubled everywhere;
 *  MySQL also treats backslashes as escapes inside strings by default. */
export function sqlLiteral(value: SqlValue, dialect: DbEngine): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") {
    // PostgreSQL refuses 1/0 for a boolean column.
    if (dialect === "postgres") return value ? "TRUE" : "FALSE";
    return value ? "1" : "0";
  }
  const escaped = dialect === "mysql" ? String(value).replace(/\\/g, "\\\\") : String(value);
  return `'${escaped.replace(/'/g, "''")}'`;
}

/** `ident = literal`, or `ident IS NULL` for a null value — `= NULL` never
 *  matches in SQL. */
export function sqlEquals(ident: string, value: SqlValue, dialect: DbEngine): string {
  return value === null || value === undefined
    ? `${quoteIdent(ident, dialect)} IS NULL`
    : `${quoteIdent(ident, dialect)} = ${sqlLiteral(value, dialect)}`;
}

/** `INSERT INTO table (columns) VALUES (values);` where `values` are already
 *  rendered SQL. With no column, inserts a row of defaults; MySQL has no
 *  `DEFAULT VALUES` clause and spells it `() VALUES ()`. */
export function insertSql(table: string, columns: string[], renderedValues: string[], dialect: DbEngine): string {
  const target = quoteTableName(table, dialect);
  if (columns.length === 0) {
    return dialect === "mysql" ? `INSERT INTO ${target} () VALUES ();` : `INSERT INTO ${target} DEFAULT VALUES;`;
  }
  const columnList = columns.map((column) => quoteIdent(column, dialect)).join(", ");
  return `INSERT INTO ${target} (${columnList}) VALUES (${renderedValues.join(", ")});`;
}
