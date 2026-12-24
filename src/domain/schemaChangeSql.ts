/**
 * Schema changes started from the explorer: index a column, point it at
 * another table (foreign key), rename it, change its type, make it required
 * or optional, drop it; add a column to a
 * table, rename or drop the table; drop an index. Each is a migration for the
 * user to read (and finish: new names are placeholders) before running it.
 * Nothing here runs anything.
 *
 * Changes an engine cannot make in place are refused with the reason, so the
 * explorer can grey them out: SQLite has no ALTER COLUMN.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { ColumnInfo, IndexInfo, TableInfo } from "../types";
import type { DbEngine } from "./connections";
import { migrationSlug } from "./migrationFiles";
import { quoteIdent, quoteTableName } from "./sqlFormat";

export type ColumnChange = "index" | "rename" | "changeType" | "toggleRequired" | "drop";
export type TableChange = "addColumn" | "rename" | "drop";

export interface SchemaChange {
  title: string;
  sql: string;
}

const SQLITE_ALTER_COLUMN_REFUSAL = "SQLite can't alter a column in place: rebuild the table instead.";
const PRIMARY_INDEX_REFUSAL = "It backs the primary key: drop the primary key constraint instead.";
const NEW_NAME_SUFFIX = "_new";
const NEW_COLUMN_NAME = "new_column";
const NEW_COLUMN_TYPE: Record<DbEngine, string> = { sqlite: "TEXT", postgres: "text", mysql: "varchar(255)" };

/** Why `dialect` can't make `change`, or null when it can. */
export function columnChangeRefusal(change: ColumnChange, dialect: DbEngine): string | null {
  const altersColumn = change === "changeType" || change === "toggleRequired";
  return altersColumn && dialect === "sqlite" ? SQLITE_ALTER_COLUMN_REFUSAL : null;
}

export function indexDropRefusal(index: IndexInfo): string | null {
  return index.primary ? PRIMARY_INDEX_REFUSAL : null;
}

/** The table's own name, without its schema. */
function bareTableName(table: TableInfo): string {
  return table.name.slice(table.name.lastIndexOf(".") + 1);
}

/** `app.orders` → `"app".`: where PostgreSQL keeps the table's indexes. */
function schemaPrefix(table: TableInfo, dialect: DbEngine): string {
  const schemaEnd = table.name.lastIndexOf(".");
  if (dialect !== "postgres" || schemaEnd < 0) return "";
  return `${quoteIdent(table.name.slice(0, schemaEnd), dialect)}.`;
}

/** The keyword `DROP` and friends need for this relation. */
function relationKeyword(table: TableInfo): string {
  if (table.materialized) return "MATERIALIZED VIEW";
  return table.kind === "view" ? "VIEW" : "TABLE";
}

export function columnChangeSql(
  table: TableInfo,
  column: ColumnInfo,
  change: ColumnChange,
  dialect: DbEngine,
): SchemaChange | null {
  if (columnChangeRefusal(change, dialect)) return null;
  const tableSql = quoteTableName(table.name, dialect);
  const columnSql = quoteIdent(column.name, dialect);
  const label = `${bareTableName(table)}.${column.name}`;
  switch (change) {
    case "index": {
      const indexName = quoteIdent(`${migrationSlug(bareTableName(table))}_${migrationSlug(column.name)}_idx`, dialect);
      return { title: `Index ${label}`, sql: `CREATE INDEX ${indexName} ON ${tableSql} (${columnSql});` };
    }
    case "rename": {
      const newName = quoteIdent(column.name + NEW_NAME_SUFFIX, dialect);
      return {
        title: `Rename ${label}`,
        sql: `-- choose the new name\nALTER TABLE ${tableSql} RENAME COLUMN ${columnSql} TO ${newName};`,
      };
    }
    case "changeType":
      return { title: `Change type of ${label}`, sql: changeTypeSql(tableSql, column, dialect) };
    case "toggleRequired":
      return {
        title: `Make ${label} ${column.notnull ? "optional" : "required"}`,
        sql: toggleRequiredSql(tableSql, column, dialect),
      };
    case "drop":
      return { title: `Drop ${label}`, sql: `ALTER TABLE ${tableSql} DROP COLUMN ${columnSql};` };
  }
}

/** MySQL's MODIFY restates the whole column: what it does not repeat is lost. */
function mysqlColumnDefinition(column: ColumnInfo, isRequired: boolean): string {
  const defaultClause = column.default !== undefined ? ` DEFAULT ${column.default}` : "";
  return `${quoteIdent(column.name, "mysql")} ${column.data_type}${isRequired ? " NOT NULL" : " NULL"}${defaultClause}`;
}

function changeTypeSql(tableSql: string, column: ColumnInfo, dialect: DbEngine): string {
  if (dialect === "mysql") {
    return (
      "-- set the new type; MODIFY restates the whole column (NULL, DEFAULT)\n" +
      `ALTER TABLE ${tableSql} MODIFY COLUMN ${mysqlColumnDefinition(column, column.notnull)};`
    );
  }
  const columnSql = quoteIdent(column.name, dialect);
  return (
    `-- set the new type; add USING ${columnSql}::new_type if values need converting\n` +
    `ALTER TABLE ${tableSql} ALTER COLUMN ${columnSql} TYPE ${column.data_type};`
  );
}

function toggleRequiredSql(tableSql: string, column: ColumnInfo, dialect: DbEngine): string {
  const isRequired = !column.notnull;
  if (dialect === "mysql") return `ALTER TABLE ${tableSql} MODIFY COLUMN ${mysqlColumnDefinition(column, isRequired)};`;
  const action = isRequired ? "SET NOT NULL" : "DROP NOT NULL";
  return `ALTER TABLE ${tableSql} ALTER COLUMN ${quoteIdent(column.name, dialect)} ${action};`;
}

export function tableChangeSql(table: TableInfo, change: TableChange, dialect: DbEngine): SchemaChange {
  const tableSql = quoteTableName(table.name, dialect);
  const name = bareTableName(table);
  switch (change) {
    case "addColumn":
      return {
        title: `Add a column to ${name}`,
        sql: `ALTER TABLE ${tableSql} ADD COLUMN ${quoteIdent(NEW_COLUMN_NAME, dialect)} ${NEW_COLUMN_TYPE[dialect]};`,
      };
    case "rename":
      return {
        title: `Rename ${name}`,
        sql: `-- choose the new name\nALTER TABLE ${tableSql} RENAME TO ${quoteIdent(name + NEW_NAME_SUFFIX, dialect)};`,
      };
    case "drop":
      return {
        title: `Drop ${name}`,
        sql: `DROP ${relationKeyword(table)} ${tableSql};`,
      };
  }
}

export function dropIndexSql(table: TableInfo, index: IndexInfo, dialect: DbEngine): SchemaChange | null {
  if (indexDropRefusal(index)) return null;
  const indexSql = quoteIdent(index.name, dialect);
  const title = `Drop index ${index.name}`;
  if (dialect === "mysql") return { title, sql: `DROP INDEX ${indexSql} ON ${quoteTableName(table.name, dialect)};` };
  const statement = `DROP INDEX ${schemaPrefix(table, dialect)}${indexSql};`;
  if (dialect === "postgres" && index.unique) {
    const constraintHint = `-- if a UNIQUE constraint owns it: ALTER TABLE ${quoteTableName(table.name, dialect)} DROP CONSTRAINT ${indexSql};`;
    return { title, sql: `${constraintHint}\n${statement}` };
  }
  return { title, sql: statement };
}

const SQLITE_FOREIGN_KEY_REFUSAL = "SQLite can't add a foreign key to an existing table: rebuild the table instead.";
/** `customer_id`, `customerId`, `customer_fk` → `customer`. */
const REFERENCE_SUFFIX = /(?:_id|_fk|Id)$/;
const PLACEHOLDER_TABLE = "referenced_table";
const PLACEHOLDER_COLUMN = "id";

/** Why a foreign key can't be added from `column`, or null when it can. */
export function foreignKeyRefusal(table: TableInfo, column: ColumnInfo, dialect: DbEngine): string | null {
  const existing = table.foreign_keys.find((key) => key.column === column.name);
  if (existing) return `It already references ${existing.to_table}.${existing.to_column}.`;
  return dialect === "sqlite" ? SQLITE_FOREIGN_KEY_REFUSAL : null;
}

/** The table a column most likely points to, from its name: `customer_id`
 *  → `customer` or `customers`, `category_id` → `categories`. */
export function guessReferencedTable(column: ColumnInfo, schema: readonly TableInfo[]): TableInfo | null {
  const stem = column.name.replace(REFERENCE_SUFFIX, "").toLowerCase();
  if (stem === column.name.toLowerCase()) return null;
  const candidates = [stem, `${stem}s`, `${stem}es`, stem.replace(/y$/, "ies")];
  const tables = schema.filter((candidate) => candidate.kind === "table");
  return tables.find((candidate) => candidates.includes(bareTableName(candidate).toLowerCase())) ?? null;
}

export function foreignKeySql(
  table: TableInfo,
  column: ColumnInfo,
  schema: readonly TableInfo[],
  dialect: DbEngine,
): SchemaChange | null {
  if (foreignKeyRefusal(table, column, dialect)) return null;
  const target = guessReferencedTable(column, schema);
  const targetKey = target?.columns.find((candidate) => candidate.pk);
  const targetSql = target ? quoteTableName(target.name, dialect) : quoteIdent(PLACEHOLDER_TABLE, dialect);
  const targetColumnSql = quoteIdent(targetKey?.name ?? PLACEHOLDER_COLUMN, dialect);
  const constraintName = quoteIdent(
    `${migrationSlug(bareTableName(table))}_${migrationSlug(column.name)}_fkey`,
    dialect,
  );
  const note = target && targetKey ? "" : "-- set the referenced table and column\n";
  return {
    title: `Foreign key ${bareTableName(table)}.${column.name}`,
    sql:
      note +
      `ALTER TABLE ${quoteTableName(table.name, dialect)} ADD CONSTRAINT ${constraintName}\n` +
      `  FOREIGN KEY (${quoteIdent(column.name, dialect)}) REFERENCES ${targetSql} (${targetColumnSql});`,
  };
}
