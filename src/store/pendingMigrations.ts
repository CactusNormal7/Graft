/**
 * The migration blocks of the page that still have to run on the project's
 * database: never applied there, or edited since they were.
 */
import { describeConnection } from "../domain/connections";
import { isMigrationOutstanding, migrationState } from "../domain/migrationStatus";
import { isSqlNode, type AnyNode, type SqlNode } from "./canvasModel";
import type { GraftState } from "./graftState";

/** The label migrations record as the database they ran on. */
export function migrationTarget(connection: GraftState["connection"]): string {
  return describeConnection(connection);
}

export function isOutstandingMigration(node: AnyNode, target: string): node is SqlNode {
  if (!isSqlNode(node) || node.data.blockType !== "migration") return false;
  return isMigrationOutstanding(migrationState(node.data.appliedMigration, node.data.sql, target));
}

/** A number, so the status bar only re-renders when the count changes. */
export function outstandingMigrationCount(state: GraftState): number {
  const target = migrationTarget(state.connection);
  return state.nodes.filter((node) => isOutstandingMigration(node, target)).length;
}
