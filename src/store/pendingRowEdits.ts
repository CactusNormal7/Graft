/** Reading the row edits that wait on the canvas, and asking before an action
 *  loses them. The edits themselves live beside the result, in its node. */
import { confirmDialog } from "../native";
import { describeTarget, isSameTarget, type DbConnection } from "../domain/connections";
import { findDatabaseConnection } from "../domain/projectDatabases";
import { plural, totalRowEdits, type RowEditsReview } from "../domain/rowEdits";
import { rowChangesWrittenAs } from "../domain/rowChanges";
import { NO_CHANGES_SQL } from "../domain/rowEditsSql";
import { resolveRowTarget, type RowTargetResult } from "../domain/rowSql";
import type { QueryResult } from "../types";
import { isResultNode, isSqlNode, type AnyNode, type ResultNode, type SqlNode } from "./canvasModel";
import type { GraftState } from "./graftState";
import {
  connectionOfBlock,
  dialectOfBlock,
  isOnActiveDatabase,
  pagesWithActiveCommitted,
  withChangedNodes,
} from "./projectSnapshot";

/** A node that shows a result: the block itself, or its result block. */
export type ResultHolder = SqlNode | ResultNode;

export function findResultHolder(nodes: AnyNode[], id: string): ResultHolder | undefined {
  const node = nodes.find((candidate) => candidate.id === id);
  return node && (isSqlNode(node) || isResultNode(node)) ? node : undefined;
}

/** Where the edits of the result set shown are kept in `rowEdits`. */
export function shownResultSetIndex(result: QueryResult): number {
  return result.shown_statement_result ?? 0;
}

/** Where the result's rows can be written back, or why they can't. */
export function rowTargetOf(state: GraftState, result: QueryResult): RowTargetResult {
  const databaseId = result.source?.databaseId;
  const connection = connectionOfBlock(state, { databaseId });
  if (!connection) return { ok: false, reason: "This result's database was removed from the project." };
  if (result.source && !isReadFrom(result, connection)) {
    const readFrom = describeTarget(result.source.connection);
    return { ok: false, reason: `These rows were read from ${readFrom}: run the query again to edit the current ones.` };
  }
  if (!isOnActiveDatabase(state, { databaseId })) {
    return { ok: false, reason: "Show this result's database in the explorer to edit its rows." };
  }
  return resolveRowTarget(result, state.dbSchema, dialectOfBlock(state, { databaseId }));
}

/** Whether the rows shown come from this database: the project may point
 *  elsewhere since they were read, where the same keys are other rows. */
export function isReadFrom({ source }: QueryResult, connection: DbConnection): boolean {
  return !source || isSameTarget(source.connection, connection);
}

/** Pending changes in the results of these nodes. */
export function countRowEditsIn(nodes: AnyNode[]): number {
  return nodes.reduce(
    (total, node) => (isSqlNode(node) || isResultNode(node) ? total + totalRowEdits(node.data.rowEdits) : total),
    0,
  );
}

export function countRowEditsInProject(state: GraftState): number {
  return pagesWithActiveCommitted(state).reduce((total, page) => total + countRowEditsIn(page.nodes), 0);
}

export function allNodes(state: GraftState): AnyNode[] {
  return pagesWithActiveCommitted(state).flatMap((page) => page.nodes);
}

/** The nodes showing a result read from this project database (null: the main one). */
export function resultHoldersOn(state: GraftState, databaseId: string | null): ResultHolder[] {
  return allNodes(state).filter((node): node is ResultHolder => {
    if (!isSqlNode(node) && !isResultNode(node)) return false;
    const source = node.data.result?.source;
    return source !== undefined && (source.databaseId ?? null) === databaseId;
  });
}

/** The nodes whose pending edits are lost when this database (null: the main
 *  one) moves to `next`: written there, they would change other rows. None
 *  when it stays the same database, reached with another password for example. */
function holdersLeftBehind(state: GraftState, databaseId: string | null, next: DbConnection): ResultHolder[] {
  const current = findDatabaseConnection(state.connection, state.addedDatabases, databaseId);
  return current && isSameTarget(current, next) ? [] : resultHoldersOn(state, databaseId);
}

/** Ask before `databaseId` (null: the main database) moves to `next` and
 *  loses its pending edits. */
export async function confirmMovingDatabase(
  state: GraftState,
  databaseId: string | null,
  next: DbConnection,
): Promise<boolean> {
  const editCount = countRowEditsIn(holdersLeftBehind(state, databaseId, next));
  const consequence = "They belong to the current database: changing its connection loses them.";
  return confirmLosingRowEdits(editCount, consequence, "Change connection");
}

/** Forget the pending edits that don't follow `databaseId` to `next`. */
export function withoutRowEditsLeftBehind(state: GraftState, databaseId: string | null, next: DbConnection) {
  return withoutRowEditsOf(state, new Set(holdersLeftBehind(state, databaseId, next).map((node) => node.id)));
}

/** The nodes whose result a run of this block replaces. */
function holdersReplacedByRun(nodes: AnyNode[], blockId: string): AnyNode[] {
  const block = nodes.find((node) => node.id === blockId);
  if (!block || !isSqlNode(block)) return [];
  const replacedIds = [block.id, block.data.emitToBlock ? block.data.linkedResultId : null];
  return nodes.filter((node) => replacedIds.includes(node.id));
}

/** Pending changes that running this block would lose, with the rows they are on. */
export function countRowEditsReplacedByRun(nodes: AnyNode[], blockId: string): number {
  return countRowEditsIn(holdersReplacedByRun(nodes, blockId));
}

/** Whether someone is at work on the rows a run of this block would replace. */
export function isResultBeingEdited(state: GraftState, blockId: string): boolean {
  const holders = holdersReplacedByRun(state.nodes, blockId);
  return countRowEditsIn(holders) > 0 || holders.some((holder) => holder.id === state.cellBeingEdited?.holderId);
}

export interface ReviewedEdits {
  holder: ResultHolder;
  resultSetIndex: number;
  review: RowEditsReview;
}

/** Forget every pending edit of these nodes, on any page. The block written
 *  for them has nothing left to run, unless its SQL was changed since: that
 *  is the user's own, and launching it asks first (see `executionSlice`). */
export function withoutRowEditsOf(
  state: GraftState,
  holderIds: ReadonlySet<string>,
): Partial<Pick<GraftState, "nodes" | "pages">> {
  const editsLost = allNodes(state)
    .filter((node): node is ResultHolder => holderIds.has(node.id) && (isSqlNode(node) || isResultNode(node)))
    .flatMap((holder) => Object.values(holder.data.rowEdits ?? {}));
  if (editsLost.length === 0) return {};

  const forgetIn = (node: AnyNode): AnyNode => {
    if (holderIds.has(node.id)) return withData(node, { rowEdits: undefined });
    const isReview = isSqlNode(node) && editsLost.some(({ review }) => review && isFollowing(node, review));
    return isReview ? withData(node, reviewBlockContents(NO_CHANGES_SQL)) : node;
  };
  return withChangedNodes(state, (nodes) => nodes.map(forgetIn));
}

function withData(node: AnyNode, patch: Record<string, unknown>): AnyNode {
  return { ...node, data: { ...node.data, ...patch } } as AnyNode;
}

/** Whether the block still holds the SQL written for the edits, and nothing
 *  of it is in the database yet. */
export function isFollowing(block: SqlNode, review: RowEditsReview): boolean {
  return block.id === review.blockId && block.data.sql === review.sql && !block.data.rowChanges?.appliedAt;
}

/** What a block holds when Graft writes row changes in it. */
export function reviewBlockContents(sql: string) {
  return { sql, rowChanges: rowChangesWrittenAs(sql) };
}

/** The edits written as SQL in this block, if it is a review block. */
export function findEditsReviewedIn(state: GraftState, reviewBlockId: string): ReviewedEdits | null {
  for (const node of allNodes(state)) {
    if (!isSqlNode(node) && !isResultNode(node)) continue;
    for (const [index, edits] of Object.entries(node.data.rowEdits ?? {})) {
      if (edits.review?.blockId !== reviewBlockId) continue;
      return { holder: node, resultSetIndex: Number(index), review: edits.review };
    }
  }
  return null;
}

/** `3 changes not applied to the database`. */
export function pendingChangesText(count: number): string {
  return `${plural(count, "change")} not applied to the database`;
}

/** `There are 3 changes not applied to the database.` */
export function thereArePendingChanges(count: number): string {
  return `There ${count === 1 ? "is" : "are"} ${pendingChangesText(count)}.`;
}

/** Ask before losing pending changes; true right away when there are none. */
export async function confirmLosingRowEdits(count: number, consequence: string, okLabel: string): Promise<boolean> {
  if (count === 0) return true;
  return confirmDialog("Discard pending changes?", `${thereArePendingChanges(count)} ${consequence}`, okLabel);
}
