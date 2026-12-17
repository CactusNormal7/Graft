/**
 * The schema of the project's database compared with another database's:
 * tables, columns, indexes and triggers found on one side only, and columns
 * whose type or nullability differ. Written as a plain-text report for a
 * canvas note: a drift check, not a migration. Nothing here runs SQL.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbSchema } from "../types";
import { diffSchemas, hasSchemaChanges, type TableChanges } from "./schemaChanges";

export interface SchemaComparison {
  isIdentical: boolean;
  /** The report, one difference per line. */
  report: string;
}

/** `here` is the project's database, `there` the one compared with it,
 *  named `otherLabel` in the report. */
export function compareSchemas(here: DbSchema, there: DbSchema, otherLabel: string): SchemaComparison {
  // diffSchemas reads "before → after": the other database, then this one.
  const differences = diffSchemas(there, here);
  if (!hasSchemaChanges(differences)) return { isIdentical: true, report: "" };

  const lines = [
    `Schema compared with ${otherLabel}`,
    "",
    listLine("Tables only here:", differences.addedTables),
    listLine(`Tables only in ${otherLabel}:`, differences.droppedTables),
    ...differences.alteredTables.map((table) => tableLine(table, otherLabel)),
  ];
  return { isIdentical: false, report: lines.filter((line) => line !== null).join("\n") };
}

function listLine(label: string, names: string[]): string | null {
  return names.length > 0 ? `${label} ${names.join(", ")}` : null;
}

/** `orders: column a only here; total: integer there, numeric here`. */
function tableLine(table: TableChanges, otherLabel: string): string {
  const parts = [
    listLine("columns only here:", table.addedColumns),
    listLine(`columns only in ${otherLabel}:`, table.droppedColumns),
    ...table.changedColumns.map((change) => change.replace(" → ", " there, ") + " here"),
    listLine("indexes only here:", table.addedIndexes),
    listLine(`indexes only in ${otherLabel}:`, table.droppedIndexes),
    listLine("triggers only here:", table.addedTriggers),
    listLine(`triggers only in ${otherLabel}:`, table.droppedTriggers),
  ];
  return `${table.table}: ${parts.filter((part) => part !== null).join("; ")}`;
}
