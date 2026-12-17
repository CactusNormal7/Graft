import { analyzeSqlObjects, normalizeObjectName } from "../domain/sqlObjects";
import { isSqlNode } from "./canvasModel";
import type { AnyNode } from "./canvasModel";
import type { GraftState } from "./graftState";

let cachedFor: { nodes: GraftState["nodes"]; dbSchema: GraftState["dbSchema"] } | null = null;
let cachedKey = "";

/**
 * Every table name a block of the page may use — the database's, plus those
 * the page's blocks create — as one newline-joined, sorted string. A string
 * keeps blocks from re-rendering on each keystroke elsewhere: it only changes
 * when the set of names does. Empty while the schema is unknown, which turns
 * the unknown-table check off.
 */
export function knownTablesKey(state: GraftState): string {
  if (cachedFor?.nodes === state.nodes && cachedFor.dbSchema === state.dbSchema) return cachedKey;
  cachedFor = { nodes: state.nodes, dbSchema: state.dbSchema };
  if (state.dbSchema.length === 0) {
    cachedKey = "";
    return cachedKey;
  }
  const names = new Set(state.dbSchema.map((table) => normalizeObjectName(table.name)));
  for (const node of state.nodes) {
    if (isSqlNode(node)) analyzeSqlObjects(node.data.sql).creates.forEach((name) => names.add(name));
  }
  cachedKey = [...names].sort().join("\n");
  return cachedKey;
}

/** The block of the page that creates `tableName` (other than `excludedId`),
 *  for "go to definition" from a table name. */
export function findBlockCreatingTable(nodes: AnyNode[], tableName: string, excludedId: string): string | null {
  const name = normalizeObjectName(tableName);
  const creator = nodes.find(
    (node) => isSqlNode(node) && node.id !== excludedId && analyzeSqlObjects(node.data.sql).creates.includes(name),
  );
  return creator?.id ?? null;
}
