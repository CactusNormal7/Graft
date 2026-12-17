/**
 * How the sidebar lays out the database structure: tables grouped by
 * PostgreSQL schema, the schemas the search_path finds first.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { TableInfo } from "../types";

export interface SchemaGroup {
  /** Null for engines without schemas (SQLite, MySQL). */
  schema: string | null;
  /** True when its tables are written without the schema prefix. */
  isOnSearchPath: boolean;
  tables: TableInfo[];
}

/** The table's name without its `schema.` prefix, for display under its schema. */
export function shortTableName(table: TableInfo): string {
  const prefix = table.schema ? `${table.schema}.` : "";
  return prefix && table.name.startsWith(prefix) ? table.name.slice(prefix.length) : table.name;
}

function isQualified(table: TableInfo): boolean {
  return shortTableName(table) !== table.name;
}

export function groupTablesBySchema(tables: TableInfo[]): SchemaGroup[] {
  const groups = new Map<string | null, SchemaGroup>();
  for (const table of tables) {
    const schema = table.schema ?? null;
    const group = groups.get(schema) ?? { schema, isOnSearchPath: false, tables: [] };
    group.isOnSearchPath ||= !isQualified(table);
    group.tables.push(table);
    groups.set(schema, group);
  }
  for (const group of groups.values()) {
    group.tables.sort((first, second) => shortTableName(first).localeCompare(shortTableName(second)));
  }
  return [...groups.values()].sort(
    (first, second) =>
      Number(second.isOnSearchPath) - Number(first.isOnSearchPath) ||
      (first.schema ?? "").localeCompare(second.schema ?? ""),
  );
}

/** Short label of what an index enforces: "primary key", "unique" or "index". */
export function describeIndexKind(index: { unique: boolean; primary: boolean }): string {
  if (index.primary) return "primary key";
  return index.unique ? "unique" : "index";
}
