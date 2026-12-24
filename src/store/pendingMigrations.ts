/**
 * The migration blocks of the page that still have to run on their database:
 * never applied there, or edited since they were.
 */
import { describeConnection, type DbConnection } from "../domain/connections";
import { isMigrationOutstanding, migrationState } from "../domain/migrationStatus";
import { isSqlNode, type AnyNode, type SqlNode } from "./canvasModel";
import type { GraftState } from "./graftState";
import { connectionOfBlock } from "./projectSnapshot";

/** The label migrations record as the database they ran on. */
export function migrationTarget(connection: DbConnection | null): string {
  return describeConnection(connection);
}

/** Where a block's migration records that it ran: its own database. */
export function migrationTargetOfBlock(state: GraftState, block: SqlNode): string {
  return migrationTarget(connectionOfBlock(state, block.data));
}

export function isOutstandingMigration(state: GraftState, node: AnyNode): node is SqlNode {
  if (!isSqlNode(node) || node.data.blockType !== "migration") return false;
  const target = migrationTargetOfBlock(state, node);
  return isMigrationOutstanding(migrationState(node.data.appliedMigration, node.data.sql, target));
}

/** A number, so the status bar only re-renders when the count changes. */
export function outstandingMigrationCount(state: GraftState): number {
  return state.nodes.filter((node) => isOutstandingMigration(state, node)).length;
}
