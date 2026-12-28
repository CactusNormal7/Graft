/** Reading the row edits that wait on the canvas, and asking before an action
 *  loses them. The edits themselves live beside the result, in its node. */
import { confirmDialog } from "../native";
import { plural, totalRowEdits, type RowEditsReview } from "../domain/rowEdits";
import { resolveRowTarget, type RowTargetResult } from "../domain/rowSql";
import type { QueryResult } from "../types";
import { isResultNode, isSqlNode, type AnyNode, type ResultNode, type SqlNode } from "./canvasModel";
import type { GraftState } from "./graftState";
import { dialectOfBlock, isOnActiveDatabase, pagesWithActiveCommitted } from "./projectSnapshot";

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
  if (!isOnActiveDatabase(state, { databaseId })) {
    return { ok: false, reason: "Show this result's database in the explorer to edit its rows." };
  }
  return resolveRowTarget(result, state.dbSchema, dialectOfBlock(state, { databaseId }));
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

/** The edits written as SQL in this block, if it is a review block. */
export function findEditsReviewedIn(nodes: AnyNode[], reviewBlockId: string): ReviewedEdits | null {
  for (const node of nodes) {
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

/** Ask before losing pending changes; true right away when there are none. */
export async function confirmLosingRowEdits(count: number, consequence: string, okLabel: string): Promise<boolean> {
  if (count === 0) return true;
  return confirmDialog("Discard pending changes?", `There are ${pendingChangesText(count)}. ${consequence}`, okLabel);
}
