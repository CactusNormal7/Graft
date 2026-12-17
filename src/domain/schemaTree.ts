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

/** An object's name without its `schema.` prefix, for display under its schema. */
export function nameWithinSchema(object: { name: string; schema?: string }): string {
  const prefix = object.schema ? `${object.schema}.` : "";
  return prefix && object.name.startsWith(prefix) ? object.name.slice(prefix.length) : object.name;
}

function isQualified(table: TableInfo): boolean {
  return nameWithinSchema(table) !== table.name;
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
    group.tables.sort((first, second) => nameWithinSchema(first).localeCompare(nameWithinSchema(second)));
  }
  return [...groups.values()].sort(
    (first, second) =>
      Number(second.isOnSearchPath) - Number(first.isOnSearchPath) ||
      (first.schema ?? "").localeCompare(second.schema ?? ""),
  );
}

/** "BEFORE INSERT OR UPDATE". */
export function describeTriggerTiming(trigger: { timing: string; events: string[] }): string {
  return `${trigger.timing} ${trigger.events.join(" OR ")}`;
}

/** Short label of what an index enforces: "primary key", "unique" or "index". */
export function describeIndexKind(index: { unique: boolean; primary: boolean }): string {
  if (index.primary) return "primary key";
  return index.unique ? "unique" : "index";
}
