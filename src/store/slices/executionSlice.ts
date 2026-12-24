/**
 * Running SQL: one block, a chain of linked blocks, or the whole page.
 * Chains follow flow links (source before target) and stop at the first error,
 * like a migration run would.
 */
import { cancelQuery, executeParameterizedSql, executeSql, readSqlError, transactionState } from "../../database";
import { planBlockRun } from "../../domain/queryParameters";
import { confirmDialog } from "../../native";
import { findDownstreamBlocks, findUpstreamBlocks, orderForExecution } from "../../domain/links";
import type { ExecStatus, QueryResult, TextRange } from "../../types";
import type { GraftState, SliceCreator } from "../graftState";
import {
  RESULT_BLOCK_OFFSET,
  RESULT_BLOCK_SIZE,
  createId,
  createLink,
  isSqlNode,
  patchNodeData,
  sqlBlocksInReadingOrder,
  displayedResult,
  BLOCK_SIZE,
  type ResultNode,
  type SqlNode,
} from "../canvasModel";
import { expandSnippets } from "../../domain/snippets";
import { locateSqlError } from "../../domain/sqlErrorLocation";
import { withRunRecord, type RunRecord } from "../../domain/runHistory";
import { mayModifyDatabase } from "../../domain/sqlStatements";
import { describeConnection, isServerConnection } from "../../domain/connections";
import { findSavedConnection, isProductionConnection } from "../savedConnections";
import { recordApplication } from "../../domain/migrationStatus";
import { shouldRunBlock, type IncomingFlowLink, type RunOutcome } from "../../domain/runConditions";
import { isOutstandingMigration, migrationTarget } from "../pendingMigrations";

export interface ExecutionSlice {
  /** True while a chain or "Run all" is in progress. */
  isRunningBatch: boolean;
  /** Run one block, or only `selection` of its SQL (the text selected in its
   *  editor). Resolves to whether it succeeded. */
  runBlock: (id: string, selection?: TextRange) => Promise<boolean>;
  /** Run a block, then every block linked after it. */
  runChain: (id: string) => Promise<void>;
  /** Run every block linked before a block, then the block itself. */
  runUpTo: (id: string) => Promise<void>;
  /** Run every SQL block of the page, in link order then reading order. */
  runAll: () => Promise<void>;
  /** Run the SQL blocks inside a zone, in the same order as `runAll`. */
  runZone: (zoneId: string) => Promise<void>;
  /** Run the page's migrations not yet applied to this database (or edited
   *  since), in the same order as `runAll`. */
  runPendingMigrations: () => Promise<void>;
  /** Whether the shared session is inside a transaction (BEGIN run in a
   *  block and not yet ended); null when the engine cannot tell. */
  isInTransaction: boolean | null;
  refreshTransactionState: () => Promise<void>;
  /** End the session's open transaction. */
  endTransaction: (outcome: TransactionOutcome) => Promise<void>;
  /** Interrupt the running statement (PostgreSQL, MySQL); the block then
   *  fails, which also stops a chain. */
  cancelRunningQuery: () => Promise<void>;
}

export type TransactionOutcome = "commit" | "rollback";

const TRANSACTION_END_STATEMENT: Record<TransactionOutcome, string> = { commit: "COMMIT", rollback: "ROLLBACK" };
const TRANSACTION_END_MESSAGE: Record<TransactionOutcome, string> = {
  commit: "Transaction committed.",
  rollback: "Transaction rolled back.",
};

/** Rows fetched per run. The UI paginates, so shipping a huge result set over
 *  IPC would be wasted work. */
const MAX_FETCH_ROWS = 5000;
const SCHEMA_CHANGING_STATEMENT = /\b(create|alter|drop|rename)\b/i;

type Setter = (partial: Partial<GraftState>) => void;

/** The flow links into a block, with their run conditions. */
function incomingFlowLinks(state: GraftState, blockId: string): IncomingFlowLink[] {
  return state.edges
    .filter((edge) => edge.target === blockId && edge.data?.kind === "flow")
    .map((edge) => ({ source: edge.source, condition: edge.data?.condition }));
}

function flowLinks(state: GraftState) {
  return state.edges.map((edge) => ({
    source: edge.source,
    target: edge.target,
    kind: edge.data?.kind ?? "flow",
  }));
}

function findSqlBlock(state: GraftState, id: string): SqlNode | undefined {
  const node = state.nodes.find((candidate) => candidate.id === id);
  return node && isSqlNode(node) ? node : undefined;
}

/** Create the companion result block (and its link) if the block has none. */
function ensureResultBlock(get: () => GraftState, set: Setter, block: SqlNode): string {
  const existingId = block.data.linkedResultId;
  if (existingId && get().nodes.some((node) => node.id === existingId)) return existingId;

  const blockWidth = block.width ?? block.data.width ?? BLOCK_SIZE.width;
  const resultBlock: ResultNode = {
    id: createId("result"),
    type: "resultBlock",
    position: { x: block.position.x + blockWidth + RESULT_BLOCK_OFFSET, y: block.position.y },
    ...(block.parentId ? { parentId: block.parentId } : {}),
    width: RESULT_BLOCK_SIZE.width,
    height: RESULT_BLOCK_SIZE.height,
    data: {
      sourceId: block.id,
      sourceTitle: block.data.title,
      status: "idle",
      result: null,
      error: null,
      width: RESULT_BLOCK_SIZE.width,
      height: RESULT_BLOCK_SIZE.height,
    },
  };
  set({
    nodes: [...patchNodeData(get().nodes, block.id, { linkedResultId: resultBlock.id }), resultBlock],
    edges: [...get().edges, createLink("result", block.id, resultBlock.id)],
  });
  return resultBlock.id;
}

/** Write a run outcome to the block, or to its result block when separated. */
function writeOutcome(
  get: () => GraftState,
  set: Setter,
  blockId: string,
  outcome: { status: ExecStatus; result: QueryResult | null; error: string | null },
) {
  const block = findSqlBlock(get(), blockId);
  if (!block) return;
  const resultBlockId = block.data.emitToBlock ? block.data.linkedResultId : null;
  if (!resultBlockId) {
    set({ nodes: patchNodeData(get().nodes, blockId, outcome) });
    return;
  }
  let nodes = patchNodeData(get().nodes, resultBlockId, outcome);
  // The block keeps its status so its header dot stays meaningful.
  nodes = patchNodeData(nodes, blockId, { status: outcome.status, error: null, result: null });
  set({ nodes });
}

/** Add a run to the block's history (kept on the block, not the result block). */
function recordRun(get: () => GraftState, set: Setter, blockId: string, record: RunRecord) {
  const block = findSqlBlock(get(), blockId);
  if (!block) return;
  set({ nodes: patchNodeData(get().nodes, blockId, { history: withRunRecord(block.data.history, record) }) });
}

/** The SQL a run would send: the selection only, when there is one. */
function typedSqlOf(block: SqlNode, selection?: TextRange): string {
  return selection ? block.data.sql.slice(selection.from, selection.to) : block.data.sql;
}

const MAX_TITLES_IN_QUESTION = 3;

/** `"A", "B" and 2 more blocks`, kept short enough for a dialog. */
function quotedList(titles: string[]): string {
  const shown = titles.slice(0, MAX_TITLES_IN_QUESTION).map((title) => `"${title}"`);
  const hiddenCount = titles.length - shown.length;
  return hiddenCount > 0 ? `${shown.join(", ")} and ${hiddenCount} more block(s)` : shown.join(", ");
}

function mayChangeSchema(block: SqlNode | undefined): boolean {
  return block !== undefined && SCHEMA_CHANGING_STATEMENT.test(block.data.sql);
}

/** Remember that the whole migration ran, on which database, and its SQL then. */
function recordMigrationApplied(get: () => GraftState, set: Setter, blockId: string, ranAt: Date) {
  const block = findSqlBlock(get(), blockId);
  if (!block) return;
  const appliedMigration = recordApplication(block.data.sql, migrationTarget(get().connection), ranAt);
  set({ nodes: patchNodeData(get().nodes, blockId, { appliedMigration }) });
}

function setStatuses(get: () => GraftState, set: Setter, ids: string[], status: ExecStatus) {
  let nodes = get().nodes;
  for (const id of ids) nodes = patchNodeData(nodes, id, { status });
  set({ nodes });
}

export const createExecutionSlice: SliceCreator<ExecutionSlice> = (set, get) => {
  /** Run one block now, without asking: its callers confirm first. */
  const executeBlock = async (id: string, selection?: TextRange): Promise<boolean> => {
    const block = findSqlBlock(get(), id);
    if (!block) return false;
    const { connection, dbStatus } = get();
    if (!connection || dbStatus === "missing") {
      const error = connection
        ? "The database file can't be found. Relink it in the project settings."
        : "This project has no database.";
      set({ nodes: patchNodeData(get().nodes, id, { status: "error", error }) });
      return false;
    }

    set({ nodes: patchNodeData(get().nodes, id, { status: "running", error: null, errorRange: null }) });
    if (block.data.emitToBlock) {
      const resultBlockId = ensureResultBlock(get, set, block);
      set({ nodes: patchNodeData(get().nodes, resultBlockId, { status: "running", error: null }) });
    }

    const typedSql = typedSqlOf(block, selection);
    const selectionStart = selection?.from ?? 0;
    const sql = expandSnippets(typedSql, get().snippets);
    const runPlan = planBlockRun(sql, block.data.parameterValues);
    if (runPlan.kind === "refused") {
      writeOutcome(get, set, id, { status: "error", result: null, error: runPlan.reason });
      return false;
    }
    const ranAt = new Date();
    const schemaBeforeRun = get().dbSchema;
    try {
      const result =
        runPlan.kind === "parameterized"
          ? await executeParameterizedSql(connection, runPlan.statement, MAX_FETCH_ROWS)
          : await executeSql(connection, sql, MAX_FETCH_ROWS);
      writeOutcome(get, set, id, { status: "success", result, error: null });
      recordRun(get, set, id, {
        ranAt: ranAt.toISOString(),
        sql: typedSql,
        isSelection: selection !== undefined,
        status: "success",
        elapsedMs: result.elapsed_ms,
        rowCount: result.columns.length > 0 ? (result.total_rows ?? result.rows.length) : null,
        rowsAffected: result.columns.length > 0 ? null : result.rows_affected,
        error: null,
      });
      if (block.data.blockType === "migration" && !selection) recordMigrationApplied(get, set, id, ranAt);
      if (SCHEMA_CHANGING_STATEMENT.test(typedSql) && !get().isRunningBatch) {
        // A chain refreshes and reports once, at its end.
        void get().refreshSchema({ reportChangesSince: schemaBeforeRun });
      }
      return true;
    } catch (rejection) {
      const { message, position } = readSqlError(rejection);
      writeOutcome(get, set, id, { status: "error", result: null, error: message });
      // Expanded {{snippets}} and bound parameters shift positions: only locate what the user typed.
      const isRunAsTyped = sql === typedSql && runPlan.kind === "script";
      const rangeInRunSql = isRunAsTyped ? locateSqlError(sql, message, position) : null;
      const errorRange = rangeInRunSql && {
        from: rangeInRunSql.from + selectionStart,
        to: rangeInRunSql.to + selectionStart,
      };
      set({ nodes: patchNodeData(get().nodes, id, { errorRange }) });
      recordRun(get, set, id, {
        ranAt: ranAt.toISOString(),
        sql: typedSql,
        isSelection: selection !== undefined,
        status: "error",
        elapsedMs: Date.now() - ranAt.getTime(),
        rowCount: null,
        rowsAffected: null,
        error: message,
      });
      return false;
    } finally {
      // A block may have opened or ended a transaction, or failed inside one.
      void get().refreshTransactionState();
    }
  };

  /** On a production server, ask before running SQL that may change it.
   *  Resolves to whether the run may go ahead. */
  const confirmProductionChanges = async (runs: { id: string; selection?: TextRange }[]): Promise<boolean> => {
    const { connection, savedConnections, snippets } = get();
    if (!isServerConnection(connection) || !isProductionConnection(savedConnections, connection)) return true;
    const changingTitles = runs.flatMap(({ id, selection }) => {
      const block = findSqlBlock(get(), id);
      const mayChange = block && mayModifyDatabase(expandSnippets(typedSqlOf(block, selection), snippets));
      return mayChange ? [block.data.title] : [];
    });
    if (changingTitles.length === 0) return true;

    const serverLabel = findSavedConnection(savedConnections, connection)?.name ?? describeConnection(connection);
    return confirmDialog(
      "Change production?",
      `${quotedList(changingTitles)} may change data or schema on ${serverLabel}, marked as production.`,
      "Run",
    );
  };

  /** Run `ids` in order, after confirmation on production. */
  const runConfirmedSequence = async (ids: string[]) => {
    if (await confirmProductionChanges(ids.map((id) => ({ id })))) await runSequence(ids);
  };

  /** Run `ids` in order; stop at the first failure and un-queue the rest. */
  const runSequence = async (ids: string[]) => {
    if (get().isRunningBatch || ids.length === 0) return;
    set({ isRunningBatch: true });
    const schemaBeforeBatch = get().dbSchema;
    const ranIds: string[] = [];
    const outcomes = new Map<string, RunOutcome>();
    const skippedTitles: string[] = [];
    setStatuses(get, set, ids, "queued");
    try {
      for (const [index, id] of ids.entries()) {
        if (!shouldRunBlock(incomingFlowLinks(get(), id), outcomes)) {
          outcomes.set(id, { isSkipped: true });
          setStatuses(get, set, [id], "idle");
          skippedTitles.push(findSqlBlock(get(), id)?.data.title ?? id);
          continue;
        }
        ranIds.push(id);
        const succeeded = await executeBlock(id);
        if (succeeded) {
          outcomes.set(id, { isSkipped: false, result: displayedResult(get().nodes, id)?.result ?? null });
          continue;
        }
        const skipped = ids.slice(index + 1);
        setStatuses(get, set, skipped, "idle");
        if (skipped.length > 0) {
          get().notify("error", `Run stopped: ${skipped.length} block(s) after the failing one were skipped.`);
        }
        return;
      }
      if (skippedTitles.length > 0) {
        get().notify("info", `Skipped ${quotedList(skippedTitles)}: a link condition was not met.`);
      }
    } finally {
      set({ isRunningBatch: false });
      // Even a failing block may have changed the schema before its error.
      if (ranIds.some((id) => mayChangeSchema(findSqlBlock(get(), id)))) {
        void get().refreshSchema({ reportChangesSince: schemaBeforeBatch });
      }
    }
  };

  const readingOrder = () => sqlBlocksInReadingOrder(get().nodes).map((node) => node.id);

  return {
    isRunningBatch: false,
    isInTransaction: false,

    refreshTransactionState: async () => {
      try {
        const { connection } = get();
        set({ isInTransaction: connection ? await transactionState(connection) : false });
      } catch {
        // Unknown is the honest answer when the session cannot be asked.
        set({ isInTransaction: null });
      }
    },

    endTransaction: async (outcome) => {
      const { connection } = get();
      if (!connection) return;
      try {
        await executeSql(connection, TRANSACTION_END_STATEMENT[outcome], 1);
        get().notify("success", TRANSACTION_END_MESSAGE[outcome]);
      } catch (rejection) {
        get().notify("error", `Could not ${outcome} the transaction.`, readSqlError(rejection).message);
      }
      await get().refreshTransactionState();
    },

    runBlock: async (id, selection) => {
      const isConfirmed = await confirmProductionChanges([{ id, selection }]);
      return isConfirmed ? executeBlock(id, selection) : false;
    },

    runChain: async (id) => {
      const chain = findDownstreamBlocks(id, flowLinks(get()));
      const ordered = orderForExecution(readingOrder().filter((blockId) => chain.has(blockId)), flowLinks(get()));
      await runConfirmedSequence(ordered);
    },

    runUpTo: async (id) => {
      const ancestry = findUpstreamBlocks(id, flowLinks(get()));
      const ordered = orderForExecution(readingOrder().filter((blockId) => ancestry.has(blockId)), flowLinks(get()));
      await runConfirmedSequence(ordered);
    },

    runAll: async () => {
      await runConfirmedSequence(orderForExecution(readingOrder(), flowLinks(get())));
    },

    runZone: async (zoneId) => {
      const insideZone = new Set(
        get()
          .nodes.filter((node) => isSqlNode(node) && node.parentId === zoneId)
          .map((node) => node.id),
      );
      const ordered = orderForExecution(readingOrder().filter((blockId) => insideZone.has(blockId)), flowLinks(get()));
      await runConfirmedSequence(ordered);
    },

    runPendingMigrations: async () => {
      const target = migrationTarget(get().connection);
      const outstandingIds = new Set(
        get()
          .nodes.filter((node) => isOutstandingMigration(node, target))
          .map((node) => node.id),
      );
      if (outstandingIds.size === 0) {
        get().notify("info", "Every migration of this page is applied to this database.");
        return;
      }
      // Ordering the whole page first keeps a migration after one it follows through other blocks.
      const pageOrder = orderForExecution(readingOrder(), flowLinks(get()));
      await runConfirmedSequence(pageOrder.filter((blockId) => outstandingIds.has(blockId)));
    },

    cancelRunningQuery: async () => {
      try {
        const wasCancelled = await cancelQuery();
        if (!wasCancelled) {
          get().notify("info", "No query is running.");
        }
      } catch (error) {
        get().notify("error", "Could not cancel the query.", String(error));
      }
    },
  };
};
