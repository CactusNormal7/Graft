/**
 * Statement templates for one table of the schema explorer: SELECT, INSERT,
 * UPDATE, DELETE, and its CREATE TABLE as far as the introspected schema
 * knows it. Each opens in a new block for the user to finish; nothing here
 * runs anything.
 *
 * The UPDATE and DELETE templates compare the key with NULL, which matches no
 * row: run unedited, they change nothing.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { ColumnInfo, TableInfo } from "../types";
import type { DbEngine } from "./connections";
import { quoteIdent, quoteTableName } from "./sqlFormat";

export type TableStatement = "select" | "insert" | "update" | "delete" | "create";

export const TABLE_STATEMENT_LABEL: Record<TableStatement, string> = {
  select: "SELECT",
  insert: "INSERT",
  update: "UPDATE",
  delete: "DELETE",
  create: "CREATE TABLE",
};

const INDENT = "  ";
const SELECT_LIMIT = 100;
const KEY_PLACEHOLDER_NOTE = "-- set the key of the row: = NULL matches nothing";

export function tableStatementSql(table: TableInfo, statement: TableStatement, dialect: DbEngine): string {
  switch (statement) {
    case "select":
      return selectSql(table, dialect);
    case "insert":
      return insertTemplateSql(table, dialect);
    case "update":
      return updateTemplateSql(table, dialect);
    case "delete":
      return deleteTemplateSql(table, dialect);
    case "create":
      return `${rebuiltSchemaHeader([table], dialect)}\n${createTableSql(table, dialect)}`;
  }
}

function selectSql(table: TableInfo, dialect: DbEngine): string {
  const columns = table.columns.map((column) => INDENT + quoteIdent(column.name, dialect)).join(",\n");
  return `SELECT\n${columns}\nFROM ${quoteTableName(table.name, dialect)}\nLIMIT ${SELECT_LIMIT};`;
}

/** Every column the database does not fill itself, each with its type. */
function insertTemplateSql(table: TableInfo, dialect: DbEngine): string {
  const columns = table.columns.filter((column) => !column.generated);
  const names = columns.map((column) => INDENT + quoteIdent(column.name, dialect)).join(",\n");
  const values = columns.map((column, index) => valueLine(column, index === columns.length - 1)).join("\n");
  return `INSERT INTO ${quoteTableName(table.name, dialect)} (\n${names}\n) VALUES (\n${values}\n);`;
}

/** `NULL,  -- name: text, required`: a value to replace, and what it must be. */
function valueLine(column: ColumnInfo, isLast: boolean): string {
  const requirement = column.notnull ? ", required" : "";
  return `${INDENT}NULL${isLast ? "" : ","} -- ${column.name}: ${column.data_type}${requirement}`;
}

function updateTemplateSql(table: TableInfo, dialect: DbEngine): string {
  const nonKeyColumns = table.columns.filter((column) => !column.pk && !column.computed);
  const setColumns = nonKeyColumns.length > 0 ? nonKeyColumns : table.columns;
  // Each line ends with a comment, so its comma goes before it.
  const assignments = setColumns.map((column, index) => {
    const comma = index === setColumns.length - 1 ? "" : ",";
    return `${INDENT}${quoteIdent(column.name, dialect)} = NULL${comma} -- ${column.data_type}`;
  });
  const target = quoteTableName(table.name, dialect);
  return `UPDATE ${target}\nSET\n${assignments.join("\n")}\n${whereKeySql(keyColumns(table), dialect)};`;
}

function deleteTemplateSql(table: TableInfo, dialect: DbEngine): string {
  return `DELETE FROM ${quoteTableName(table.name, dialect)}\n${whereKeySql(keyColumns(table), dialect)};`;
}

/** The primary key, or every column when the table has none. */
function keyColumns(table: TableInfo): ColumnInfo[] {
  const primaryKey = table.columns.filter((column) => column.pk);
  return primaryKey.length > 0 ? primaryKey : table.columns;
}

function whereKeySql(keys: ColumnInfo[], dialect: DbEngine): string {
  const conditions = keys.map((column) => `${quoteIdent(column.name, dialect)} = NULL`).join(" AND ");
  return `${KEY_PLACEHOLDER_NOTE}\nWHERE ${conditions}`;
}

/** The table as the schema explorer knows it: columns, types, NOT NULL,
 *  defaults, primary and foreign keys, CHECK constraints, indexes. */
export function createTableSql(table: TableInfo, dialect: DbEngine): string {
  const quotedTable = quoteTableName(table.name, dialect);
  const definitions = [
    ...table.columns.map((column) => columnDefinition(column, dialect)),
    ...primaryKeyConstraint(table, dialect),
    ...table.foreign_keys.map(
      (foreignKey) =>
        `FOREIGN KEY (${quoteIdent(foreignKey.column, dialect)}) ` +
        `REFERENCES ${quoteTableName(foreignKey.to_table, dialect)} (${quoteIdent(foreignKey.to_column, dialect)})`,
    ),
    ...(table.checks ?? []),
  ];
  const createTable = `CREATE TABLE ${quotedTable} (\n${definitions.map((line) => INDENT + line).join(",\n")}\n);`;
  return [createTable, ...indexStatements(table, dialect)].join("\n");
}

/** The comment that opens rebuilt SQL, with what the schema doesn't tell:
 *  SQLite's CHECK constraints, and how computed columns get their value. */
export function rebuiltSchemaHeader(tables: TableInfo[], dialect: DbEngine): string {
  const header =
    dialect === "sqlite"
      ? "-- Rebuilt from the schema: CHECK constraints are not included."
      : "-- Rebuilt from the schema.";
  const computedColumns = tables.flatMap((table) =>
    table.columns
      .filter((column) => column.computed)
      .map((column) => `${quoteTableName(table.name, dialect)}.${quoteIdent(column.name, dialect)}`),
  );
  if (computedColumns.length === 0) return header;
  return `${header}\n-- Written as ordinary columns, though the database computes them: ${computedColumns.join(", ")}.`;
}

function columnDefinition(column: ColumnInfo, dialect: DbEngine): string {
  const notNull = column.notnull && !column.pk ? " NOT NULL" : "";
  const defaultValue = column.default !== undefined ? ` DEFAULT ${column.default}` : "";
  return `${quoteIdent(column.name, dialect)} ${column.data_type}${notNull}${defaultValue}`;
}

function primaryKeyConstraint(table: TableInfo, dialect: DbEngine): string[] {
  const primaryKey = table.columns.filter((column) => column.pk);
  if (primaryKey.length === 0) return [];
  return [`PRIMARY KEY (${primaryKey.map((column) => quoteIdent(column.name, dialect)).join(", ")})`];
}

/** Indexes other than the primary key's; an expression index is copied as
 *  the engine printed it. */
function indexStatements(table: TableInfo, dialect: DbEngine): string[] {
  return (table.indexes ?? [])
    .filter((index) => !index.primary)
    .map((index) => {
      const unique = index.unique ? "UNIQUE " : "";
      const columns = index.columns
        .map((column) => (column.startsWith("(") ? column : quoteIdent(column, dialect)))
        .join(", ");
      return `CREATE ${unique}INDEX ${quoteIdent(index.name, dialect)} ON ${quoteTableName(table.name, dialect)} (${columns});`;
    });
}
