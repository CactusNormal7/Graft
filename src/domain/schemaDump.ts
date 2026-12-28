/**
 * The whole introspected schema as one SQL script: the enum types the
 * columns may use, every table (with its keys, CHECK constraints and indexes)
 * in an order where a referenced table comes before the tables pointing at
 * it, then every view whose definition the server shared. It opens in a script block to review; nothing runs.
 *
 * Routines and triggers are left out: their bodies hold semicolons that a
 * plain script cannot split safely on every engine. The explorer opens each
 * one's definition on its own.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { EnumInfo, TableInfo } from "../types";
import type { DbEngine } from "./connections";
import { quoteTableName, sqlLiteral } from "./sqlFormat";
import { createTableSql, rebuiltSchemaHeader } from "./tableSql";

const VIEW_KIND = "view";
const ROUTINES_NOTE = "-- Routines and triggers are not included: open each one from the schema explorer.";
const CYCLE_NOTE = "-- These tables reference each other: add their foreign keys after creating them.";

/** `CREATE TYPE … AS ENUM (…)`, labels in their declared order. */
export function createEnumSql(enumType: EnumInfo): string {
  const labels = enumType.values.map((value) => sqlLiteral(value, "postgres")).join(", ");
  return `CREATE TYPE ${quoteTableName(enumType.name, "postgres")} AS ENUM (${labels});`;
}

export function schemaDumpSql(schema: TableInfo[], dialect: DbEngine, enums: EnumInfo[] = []): string {
  const tables = schema.filter((relation) => relation.kind !== VIEW_KIND);
  const views = schema.filter((relation) => relation.kind === VIEW_KIND);
  const { ordered, cyclic } = orderByForeignKeys(tables);

  const sections = [
    `${rebuiltSchemaHeader(tables, dialect)}\n${ROUTINES_NOTE}`,
    ...enums.map(createEnumSql),
    ...ordered.map((table) => createTableSql(table, dialect)),
    ...(cyclic.length > 0 ? [CYCLE_NOTE, ...cyclic.map((table) => createTableSql(table, dialect))] : []),
    ...views.map(viewSql),
  ];
  return sections.join("\n\n") + "\n";
}

/** A view's statement, ended by one semicolon; a note when the server did
 *  not share it. */
function viewSql(view: TableInfo): string {
  if (!view.definition) return `-- View ${view.name}: its definition is not readable with this user.`;
  const statement = view.definition.trim().replace(/;+$/, "");
  return `${statement};`;
}

interface TableOrder {
  /** Every table after the tables it references. */
  ordered: TableInfo[];
  /** Tables caught in a foreign-key cycle, in their original order. */
  cyclic: TableInfo[];
}

/** Topological order on foreign keys. A self-reference does not count, and a
 *  reference to a table outside the schema is ignored. */
export function orderByForeignKeys(tables: TableInfo[]): TableOrder {
  const names = new Set(tables.map((table) => table.name));
  const placed = new Set<string>();
  const ordered: TableInfo[] = [];
  let remaining = tables;

  while (remaining.length > 0) {
    const ready = remaining.filter((table) =>
      table.foreign_keys.every(
        (foreignKey) =>
          foreignKey.to_table === table.name || !names.has(foreignKey.to_table) || placed.has(foreignKey.to_table),
      ),
    );
    if (ready.length === 0) break;
    for (const table of ready) {
      ordered.push(table);
      placed.add(table.name);
    }
    remaining = remaining.filter((table) => !placed.has(table.name));
  }
  return { ordered, cyclic: remaining };
}
