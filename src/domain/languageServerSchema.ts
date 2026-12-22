/**
 * The project schema in the JSON shape sql-language-server reads (its "json"
 * adapter): Graft introspects the database itself and hands the result over,
 * so the language server never connects to a database nor sees a password.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { RoutineInfo, TableInfo } from "../types";

export interface LanguageServerSchema {
  tables: {
    catalog: null;
    /** The PostgreSQL schema of a table named `schema.table`, else null. */
    database: string | null;
    tableName: string;
    columns: { columnName: string; description: string }[];
  }[];
  functions: { name: string; description: string }[];
}

/** `app.orders` → `["app", "orders"]`; a bare name has no schema. */
function splitQualifiedName(name: string): [string | null, string] {
  const schemaEnd = name.lastIndexOf(".");
  return schemaEnd < 0 ? [null, name] : [name.slice(0, schemaEnd), name.slice(schemaEnd + 1)];
}

export function toLanguageServerSchema(tables: TableInfo[], routines: RoutineInfo[]): LanguageServerSchema {
  return {
    tables: tables.map((table) => {
      const [database, tableName] = splitQualifiedName(table.name);
      return {
        catalog: null,
        database,
        tableName,
        columns: table.columns.map((column) => ({ columnName: column.name, description: column.data_type })),
      };
    }),
    functions: routines.map((routine) => ({
      name: splitQualifiedName(routine.name)[1],
      description: `${routine.kind} ${routine.name}(${routine.arguments})`,
    })),
  };
}
