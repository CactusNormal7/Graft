/**
 * What changed in the database structure between two reads of the schema:
 * tables and views created or dropped, and per table the columns, indexes
 * and triggers added, dropped or retyped. Shown after a block changes the
 * schema, so a migration's effect is visible without opening the explorer.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbSchema, TableInfo } from "../types";

export interface TableChanges {
  table: string;
  addedColumns: string[];
  droppedColumns: string[];
  /** `name: OLD → NEW` for a column whose type or nullability changed. */
  changedColumns: string[];
  addedIndexes: string[];
  droppedIndexes: string[];
  addedTriggers: string[];
  droppedTriggers: string[];
}

export interface SchemaChanges {
  addedTables: string[];
  droppedTables: string[];
  alteredTables: TableChanges[];
}

export function diffSchemas(before: DbSchema, after: DbSchema): SchemaChanges {
  const beforeByName = new Map(before.map((table) => [table.name, table]));
  const afterByName = new Map(after.map((table) => [table.name, table]));
  const alteredTables = after.flatMap((table) => {
    const previous = beforeByName.get(table.name);
    const changes = previous ? diffTable(previous, table) : null;
    return changes ? [changes] : [];
  });
  return {
    addedTables: after.filter((table) => !beforeByName.has(table.name)).map((table) => table.name),
    droppedTables: before.filter((table) => !afterByName.has(table.name)).map((table) => table.name),
    alteredTables,
  };
}

/** The changes to one table, or null when it is unchanged. */
function diffTable(before: TableInfo, after: TableInfo): TableChanges | null {
  const beforeColumns = new Map(before.columns.map((column) => [column.name, column]));
  const afterColumnNames = new Set(after.columns.map((column) => column.name));
  const changedColumns = after.columns.flatMap((column) => {
    const previous = beforeColumns.get(column.name);
    if (!previous) return [];
    const previousShape = columnShape(previous.data_type, previous.notnull);
    const shape = columnShape(column.data_type, column.notnull);
    return previousShape === shape ? [] : [`${column.name}: ${previousShape} → ${shape}`];
  });
  const indexes = addedAndDropped(namesOf(before.indexes), namesOf(after.indexes));
  const triggers = addedAndDropped(namesOf(before.triggers), namesOf(after.triggers));
  const changes: TableChanges = {
    table: after.name,
    addedColumns: after.columns.filter((column) => !beforeColumns.has(column.name)).map((column) => column.name),
    droppedColumns: before.columns.filter((column) => !afterColumnNames.has(column.name)).map((column) => column.name),
    changedColumns,
    addedIndexes: indexes.added,
    droppedIndexes: indexes.dropped,
    addedTriggers: triggers.added,
    droppedTriggers: triggers.dropped,
  };
  return countTableChanges(changes) > 0 ? changes : null;
}

function columnShape(dataType: string, isNotNull: boolean): string {
  return isNotNull ? `${dataType} NOT NULL` : dataType;
}

function namesOf(items: { name: string }[] | undefined): string[] {
  return (items ?? []).map((item) => item.name);
}

function addedAndDropped(before: string[], after: string[]): { added: string[]; dropped: string[] } {
  const beforeNames = new Set(before);
  const afterNames = new Set(after);
  return {
    added: after.filter((name) => !beforeNames.has(name)),
    dropped: before.filter((name) => !afterNames.has(name)),
  };
}

function countTableChanges(changes: TableChanges): number {
  return (
    changes.addedColumns.length +
    changes.droppedColumns.length +
    changes.changedColumns.length +
    changes.addedIndexes.length +
    changes.droppedIndexes.length +
    changes.addedTriggers.length +
    changes.droppedTriggers.length
  );
}

export function hasSchemaChanges(changes: SchemaChanges): boolean {
  return changes.addedTables.length + changes.droppedTables.length + changes.alteredTables.length > 0;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** One line for a toast: `+1 table, −1 table, 2 altered`. */
export function summarizeSchemaChanges(changes: SchemaChanges): string {
  const parts = [
    changes.addedTables.length > 0 ? `+${plural(changes.addedTables.length, "table")}` : null,
    changes.droppedTables.length > 0 ? `−${plural(changes.droppedTables.length, "table")}` : null,
    changes.alteredTables.length > 0 ? `${changes.alteredTables.length} altered` : null,
  ];
  return parts.filter((part) => part !== null).join(", ");
}

function listLine(label: string, names: string[]): string | null {
  return names.length > 0 ? `${label} ${names.join(", ")}` : null;
}

/** One line per change, for the toast's detail. */
export function describeSchemaChanges(changes: SchemaChanges): string {
  const tableLines = [listLine("+ table", changes.addedTables), listLine("− table", changes.droppedTables)];
  const alteredLines = changes.alteredTables.map((table) => {
    const parts = [
      listLine("+ column", table.addedColumns),
      listLine("− column", table.droppedColumns),
      listLine("~", table.changedColumns),
      listLine("+ index", table.addedIndexes),
      listLine("− index", table.droppedIndexes),
      listLine("+ trigger", table.addedTriggers),
      listLine("− trigger", table.droppedTriggers),
    ].filter((part) => part !== null);
    return `${table.table}: ${parts.join("; ")}`;
  });
  return [...tableLines, ...alteredLines].filter((line) => line !== null).join("\n");
}
