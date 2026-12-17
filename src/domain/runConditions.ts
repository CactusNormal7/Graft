/**
 * Conditional execution links: "run the target after the source, only if the
 * source returned (or changed) rows", or "only if it did not". A check block
 * can then guard a migration: `SELECT … WHERE <problem>` linked "if no rows"
 * to the fix lets the chain go on only when the check finds nothing.
 *
 * During a run, a block is skipped when one of its incoming links' condition
 * is not met, or when a block it follows was itself skipped. Independent
 * branches go on.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { QueryResult } from "../types";

export type RunCondition = "ifRows" | "ifNoRows";

export const RUN_CONDITION_LABEL: Record<RunCondition, string> = {
  ifRows: "if rows",
  ifNoRows: "if no rows",
};

export const RUN_CONDITION_DESCRIPTION: Record<RunCondition, string> = {
  ifRows: "Runs only if the previous block returned or changed rows",
  ifNoRows: "Runs only if the previous block returned or changed no rows",
};

/** Always → if rows → if no rows → always: the order the link toolbar cycles in. */
export function nextRunCondition(condition: RunCondition | undefined): RunCondition | undefined {
  if (condition === undefined) return "ifRows";
  return condition === "ifRows" ? "ifNoRows" : undefined;
}

/** Rows a SELECT returned, or rows another statement changed. */
function rowCountOf(result: QueryResult): number {
  return result.columns.length > 0 ? (result.total_rows ?? result.rows.length) : result.rows_affected;
}

export function isRunConditionMet(condition: RunCondition | undefined, result: QueryResult | null): boolean {
  if (condition === undefined) return true;
  const hasRows = result !== null && rowCountOf(result) > 0;
  return condition === "ifRows" ? hasRows : !hasRows;
}

export interface IncomingFlowLink {
  source: string;
  condition?: RunCondition;
}

/** What happened to a block earlier in the same run. */
export type RunOutcome = { isSkipped: true } | { isSkipped: false; result: QueryResult | null };

/**
 * Whether a block runs, given the links into it and what happened to the
 * blocks they come from in this run. Links from blocks outside the run
 * (a chain started midway) are not waited for.
 */
export function shouldRunBlock(
  incoming: readonly IncomingFlowLink[],
  outcomes: ReadonlyMap<string, RunOutcome>,
): boolean {
  return incoming.every((link) => {
    const outcome = outcomes.get(link.source);
    if (!outcome) return true;
    return !outcome.isSkipped && isRunConditionMet(link.condition, outcome.result);
  });
}
