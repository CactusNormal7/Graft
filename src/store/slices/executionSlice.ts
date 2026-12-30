/**
 * Running SQL: one block, a chain of linked blocks, or the whole page.
 * Chains follow flow links (source before target) and stop at the first error,
 * like a migration run would.
 */
import {
  applyRowChanges,
  cancelQuery,
  executeParameterizedSql,
  executeSql,
  readSqlError,
  transactionState,
} from "../../database";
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
  isResultNode,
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
import { describeConnection, describeTarget, isServerConnection, type DbConnection } from "../../domain/connections";
import { databaseChoices, findDatabaseConnection, findDatabaseName } from "../../domain/projectDatabases";
import { relativeTime } from "../../domain/relativeTime";
import { cutAfterStatements, hasEveryStatement, holdsRowChanges, isAsWritten } from "../../domain/rowChanges";
import { recordsClaudeRun } from "../../domain/claudeRun";
import { totalRowEdits } from "../../domain/rowEdits";
import { isTransactionScript } from "../../domain/transactionScript";
import {
  countRowEditsReplacedByRun,
  findEditsReviewedIn,
  isReadFrom,
  pendingChangesText,
  withoutRowEditsOf,
} from "../pendingRowEdits";
import { connectionOfBlock, isOnActiveDatabase, withChangedNodes } from "../projectSnapshot";
import { invoke } from "@tauri-apps/api/core";
import { findSavedConnection, isProductionConnection } from "../savedConnections";
import { recordApplication } from "../../domain/migrationStatus";
import { shouldRunBlock, type IncomingFlowLink, type RunOutcome } from "../../domain/runConditions";
import { isOutstandingMigration, migrationTargetOfBlock } from "../pendingMigrations";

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
  /** Whether a session of the project is inside a transaction (BEGIN run in
   *  a block and not yet ended); null when a session could not answer. */
  isInTransaction: boolean | null;
  /** The databases whose session is inside a transaction (null: the main one). */
  openTransactionDatabaseIds: (string | null)[];
  refreshTransactionState: () => Promise<void>;
  /** End the open transactions; when none is known open, the
   *  one on the explored database. */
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
/** Changes what the explorer shows: the structure, or who may use it. */
const SCHEMA_CHANGING_STATEMENT = /\b(create|alter|drop|rename|grant|revoke)\b/i;

type Setter = (partial: Partial<GraftState>) => void;

/** Whether this database's session is inside a transaction; null when unknown. */
async function askTransactionState(connection: DbConnection): Promise<boolean | null> {
  try {
    return await transactionState(connection);
  } catch {
    // Unknown is the honest answer when the session cannot be asked.
    return null;
  }
}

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

/** Write a run outcome to the block, or to its result block when separated.
 *  Edits pending on the previous rows go with them: the run asked first. The
 *  block they were written in then has nothing left to run. */
function writeOutcome(
  get: () => GraftState,
  set: Setter,
  blockId: string,
  outcome: { status: ExecStatus; result: QueryResult | null; error: string | null },
) {
  const block = findSqlBlock(get(), blockId);
  if (!block) return;
  const resultBlockId = block.data.emitToBlock ? block.data.linkedResultId : null;
  get().closeCell(resultBlockId || blockId);
  set(withoutRowEditsOf(get(), new Set([blockId, resultBlockId ?? blockId])));
  if (!resultBlockId) {
    set({ nodes: patchNodeData(get().nodes, blockId, outcome) });
    return;
  }
  let nodes = patchNodeData(get().nodes, resultBlockId, outcome);
  // The block keeps its status so its header dot stays meaningful.
  nodes = patchNodeData(nodes, blockId, {
    status: outcome.status,
    error: null,
    result: null,
  });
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

/** The run covers every statement of the block. */
function isWholeRun(block: SqlNode, selection?: TextRange): boolean {
  return hasEveryStatement(typedSqlOf(block, selection), block.data.sql);
}

/** `"A", "B" and 2 more blocks`, kept short enough for a dialog. */
function quotedList(titles: string[]): string {
  const shown = titles.slice(0, MAX_TITLES_IN_QUESTION).map((title) => `"${title}"`);
  const hiddenCount = titles.length - shown.length;
  return hiddenCount > 0 ? `${shown.join(", ")} and ${hiddenCount} more block(s)` : shown.join(", ");
}

/** Whether a block may have changed the structure the explorer shows. */
function mayChangeExploredSchema(state: GraftState, block: SqlNode | undefined): boolean {
  return block !== undefined && isOnActiveDatabase(state, block.data) && SCHEMA_CHANGING_STATEMENT.test(block.data.sql);
}

/** Why a block can't run on `connection`, its database; null when it can. */
async function whyDatabaseUnavailable(
  state: GraftState,
  block: SqlNode,
  connection: DbConnection | null,
): Promise<string | null> {
  if (!connection) {
    return block.data.databaseId
      ? "This block's database was removed from the project: pick another one in its header."
      : "This project has no database.";
  }
  if (connection.engine !== "sqlite") return null;
  // Opening a missing SQLite file would create an empty database behind the user's back.
  const isMissing = isOnActiveDatabase(state, block.data)
    ? state.dbStatus === "missing"
    : !(await invoke<boolean>("path_exists", { path: connection.path }));
  return isMissing ? "The database file can't be found. Relink it in the project settings." : null;
}

/** Remember that the whole migration ran, on which database, and its SQL then. */
function recordMigrationApplied(get: () => GraftState, set: Setter, blockId: string, ranAt: Date) {
  const block = findSqlBlock(get(), blockId);
  if (!block) return;
  const appliedMigration = recordApplication(block.data.sql, migrationTargetOfBlock(get(), block), ranAt);
  set({ nodes: patchNodeData(get().nodes, blockId, { appliedMigration }) });
}

/** Remember that the block's row changes are in the database. */
function recordRowChangesApplied(get: () => GraftState, set: Setter, block: SqlNode, ranAt: Date) {
  const rowChanges = { ...block.data.rowChanges, appliedAt: ranAt.toISOString() };
  set({ nodes: patchNodeData(get().nodes, block.id, { rowChanges }) });
}

function setStatuses(get: () => GraftState, set: Setter, ids: string[], status: ExecStatus) {
  let nodes = get().nodes;
  for (const id of ids) nodes = patchNodeData(nodes, id, { status });
  set({ nodes });
}

/** Take blocks out of the queue without running them. One whose rows hold
 *  pending changes shows them again: nothing replaced them after all. */
function unqueue(get: () => GraftState, set: Setter, ids: string[]) {
  const hasPendingEdits = (id: string) => totalRowEdits(findSqlBlock(get(), id)?.data.rowEdits) > 0;
  setStatuses(get, set, ids.filter(hasPendingEdits), "success");
  setStatuses(get, set, ids.filter((id) => !hasPendingEdits(id)), "idle");
}

interface BlockRun {
  id: string;
  /** Only this part of its SQL. */
  selection?: TextRange;
}

/** Something to agree to before a run. */
interface RunConcern {
  title: string;
  message: string;
  okLabel: string;
}

export const createExecutionSlice: SliceCreator<ExecutionSlice> = (set, get) => {
  /** Run one block now, without asking: its callers confirm first. */
  const executeBlock = async (id: string, selection?: TextRange): Promise<boolean> => {
    const block = findSqlBlock(get(), id);
    if (!block) return false;
    const connection = connectionOfBlock(get(), block.data);
    const unavailableReason = await whyDatabaseUnavailable(get(), block, connection);
    if (unavailableReason || !connection) {
      set({ nodes: patchNodeData(get().nodes, id, { status: "error", error: unavailableReason }) });
      return false;
    }

    set({ nodes: patchNodeData(get().nodes, id, { status: "running", error: null, errorRange: null }) });
    if (block.data.emitToBlock) {
      const resultBlockId = ensureResultBlock(get, set, block);
      set({ nodes: patchNodeData(get().nodes, resultBlockId, { status: "running", error: null }) });
    }

    const typedSql = typedSqlOf(block, selection);
    const selectionStart = selection?.from ?? 0;
    const isWhole = isWholeRun(block, selection);
    // Written by Graft, down to the values: nothing in it stands for anything else.
    const isCheckedRowChanges = isWhole && isAsWritten(block.data);
    const sql = isCheckedRowChanges ? typedSql : expandSnippets(typedSql, get().snippets);
    const runPlan = planBlockRun(sql, block.data.parameterValues);
    if (runPlan.kind === "refused") {
      writeOutcome(get, set, id, { status: "error", result: null, error: runPlan.reason });
      return false;
    }
    const ranAt = new Date();
    const schemaBeforeRun = get().dbSchema;
    try {
      const result = isCheckedRowChanges
        ? await applyRowChanges(connection, cutAfterStatements(sql))
        : runPlan.kind === "parameterized"
          ? await executeParameterizedSql(connection, runPlan.statement, MAX_FETCH_ROWS)
          : await executeSql(connection, sql, MAX_FETCH_ROWS, isTransactionScript(sql));
      const source = { sql, databaseId: block.data.databaseId, connection };
      writeOutcome(get, set, id, { status: "success", result: { ...result, source }, error: null });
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
      const isExploredDatabase = isOnActiveDatabase(get(), block.data);
      if (SCHEMA_CHANGING_STATEMENT.test(typedSql) && isExploredDatabase && !get().isRunningBatch) {
        // A chain refreshes and reports once, at its end.
        void get().refreshSchema({ reportChangesSince: schemaBeforeRun });
      }
      if (isWhole && holdsRowChanges(block.data)) recordRowChangesApplied(get, set, block, ranAt);
      if (mayModifyDatabase(sql)) await settleReviewedEdits(id, isWhole ? block.data.sql : typedSql, connection);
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

  /** A review block just ran: the changes it held are in the database, so
   *  they stop being pending and the table reads its rows again. */
  const settleReviewedEdits = async (reviewBlockId: string, ranSql: string, ranOn: DbConnection) => {
    const reviewed = findEditsReviewedIn(get(), reviewBlockId);
    if (!reviewed) return;
    const { holder, resultSetIndex, review } = reviewed;
    if (holder.data.result && !isReadFrom(holder.data.result, ranOn)) {
      get().notify(
        "info",
        "The table keeps its pending changes.",
        `They were applied to ${describeTarget(ranOn)}, not to the database its rows come from.`,
      );
      return;
    }
    if (ranSql !== review.sql) {
      get().notify(
        "info",
        "The table keeps its pending changes.",
        "The SQL that ran isn't the one written for them, so Graft can't tell what it applied. Discard them if it applied them all.",
      );
      return;
    }
    const rowEdits = { ...holder.data.rowEdits };
    delete rowEdits[resultSetIndex];
    set(withChangedNodes(get(), (nodes) => patchNodeData(nodes, holder.id, { rowEdits })));

    const source = findSqlBlock(get(), isResultNode(holder) ? holder.data.sourceId : holder.id);
    const isSameQuery =
      source !== undefined &&
      expandSnippets(source.data.sql, get().snippets) === holder.data.result?.source?.sql &&
      !mayModifyDatabase(source.data.sql);
    if (isSameQuery && countRowEditsReplacedByRun(get().nodes, source.id) === 0) await executeBlock(source.id);
    else get().notify("success", "Changes applied.", "Run the query again to see them in its result.");
  };

  /** Running SQL that may change a production server. */
  const productionConcern = (runs: BlockRun[]): RunConcern | null => {
    const { savedConnections, snippets } = get();
    const changingTitles: string[] = [];
    const serverLabels = new Set<string>();
    for (const { id, selection } of runs) {
      const block = findSqlBlock(get(), id);
      const connection = block ? connectionOfBlock(get(), block.data) : null;
      if (!block || !isServerConnection(connection) || !isProductionConnection(savedConnections, connection)) continue;
      if (!mayModifyDatabase(expandSnippets(typedSqlOf(block, selection), snippets))) continue;
      changingTitles.push(block.data.title);
      serverLabels.add(findSavedConnection(savedConnections, connection)?.name ?? describeConnection(connection));
    }
    if (changingTitles.length === 0) return null;
    return {
      title: "Change production?",
      message: `${quotedList(changingTitles)} may change data or schema on ${[...serverLabels].join(", ")}, marked as production.`,
      okLabel: "Run",
    };
  };

  /** Replacing results whose rows hold pending changes. */
  const pendingEditsConcern = (ids: string[]): RunConcern | null => {
    const { nodes } = get();
    const editedIds = ids.filter((id) => countRowEditsReplacedByRun(nodes, id) > 0);
    if (editedIds.length === 0) return null;
    const editCount = editedIds.reduce((total, id) => total + countRowEditsReplacedByRun(nodes, id), 0);
    const titles = editedIds.map((id) => findSqlBlock(get(), id)?.data.title ?? id);
    return {
      title: "Discard pending changes?",
      message: `The result of ${quotedList(titles)} has ${pendingChangesText(editCount)}. Running again replaces its rows and loses them.`,
      okLabel: "Discard and run",
    };
  };

  /** Launching changes that are in the database already, or that the table
   *  they come from no longer holds. */
  const rowChangesConcern = ({ id, selection }: BlockRun): RunConcern | null => {
    const block = findSqlBlock(get(), id);
    if (!block || !holdsRowChanges(block.data) || !mayModifyDatabase(typedSqlOf(block, selection))) return null;
    const connection = connectionOfBlock(get(), block.data);
    if (!connection) return null; // Nothing will run: the block says why.
    const { title, rowChanges } = block.data;
    const target = describeTarget(connection);
    if (rowChanges?.appliedAt) {
      return {
        title: "Apply these changes again?",
        message: `"${title}" was already applied (${relativeTime(rowChanges.appliedAt)}). Running it again writes its changes to ${target}: the rows it adds could be there twice.`,
        okLabel: "Apply again",
      };
    }
    const editedResult = findEditsReviewedIn(get(), id)?.holder.data.result;
    if (editedResult && isReadFrom(editedResult, connection)) return null;
    if (editedResult?.source) {
      return {
        title: "Apply these changes to another database?",
        message: `The changes of "${title}" were made on rows read from ${describeTarget(editedResult.source.connection)}. Running it writes them to ${target}, where the same keys may be other rows.`,
        okLabel: "Apply",
      };
    }
    return {
      title: "Apply these changes?",
      message: `No table shows the changes of "${title}" as pending any more: they were discarded, or the project was closed since. Running it still writes them, to ${target}.`,
      okLabel: "Apply",
    };
  };

  /** Launching SQL that Claude already ran on the database. */
  const claudeRunConcern = ({ id }: BlockRun): RunConcern | null => {
    const block = findSqlBlock(get(), id);
    if (!block?.data.claudeRun || !recordsClaudeRun(block.data) || block.data.claudeRun.outcome === "failed") return null;
    return {
      title: "Run what Claude ran again?",
      message: `"${block.data.title}" records SQL that Claude already ran on ${block.data.claudeRun.database}. Running it makes its changes a second time.`,
      okLabel: "Run again",
    };
  };

  /** Ask once, whatever there is to agree to. Resolves to whether the run
   *  may go ahead. */
  const confirmRun = async (runs: BlockRun[]): Promise<boolean> => {
    const concerns = [
      ...runs.map(rowChangesConcern),
      ...runs.map(claudeRunConcern),
      pendingEditsConcern(runs.map(({ id }) => id)),
      productionConcern(runs),
    ].filter((concern) => concern !== null);
    if (concerns.length === 0) return true;
    const [{ title, okLabel }] = concerns;
    return confirmDialog(title, concerns.map((concern) => concern.message).join("\n\n"), okLabel);
  };

  /** Run `ids` in order, after confirmation when they change production or
   *  replace edited rows. Row changes and the records of what Claude ran stay
   *  out: they are applied once, or again only by launching their own block. */
  const runConfirmedSequence = async (ids: string[]) => {
    const isLeftOut = (id: string) => {
      const block = findSqlBlock(get(), id);
      return block !== undefined && (holdsRowChanges(block.data) || recordsClaudeRun(block.data));
    };
    const leftOutTitles = ids.filter(isLeftOut).map((id) => findSqlBlock(get(), id)!.data.title);
    const launchedIds = ids.filter((id) => !isLeftOut(id));
    if (!(await confirmRun(launchedIds.map((id) => ({ id }))))) return;
    if (leftOutTitles.length > 0) {
      get().notify("info", `Left out ${quotedList(leftOutTitles)}.`, "Row changes, and what Claude already ran, only run when you launch their own block.");
    }
    await runSequence(launchedIds);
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
          unqueue(get, set, [id]);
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
        unqueue(get, set, skipped);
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
      if (ranIds.some((id) => mayChangeExploredSchema(get(), findSqlBlock(get(), id)))) {
        void get().refreshSchema({ reportChangesSince: schemaBeforeBatch });
      }
    }
  };

  const readingOrder = () => sqlBlocksInReadingOrder(get().nodes).map((node) => node.id);

  return {
    isRunningBatch: false,
    isInTransaction: false,
    openTransactionDatabaseIds: [],

    refreshTransactionState: async () => {
      const databases = databaseChoices(get().connection, get().addedDatabases);
      const states = await Promise.all(databases.map((database) => askTransactionState(database.connection)));
      const openTransactionDatabaseIds = databases.filter((_, index) => states[index] === true).map(({ id }) => id);
      const isUnknown = states.some((state) => state === null);
      set({
        openTransactionDatabaseIds,
        isInTransaction: openTransactionDatabaseIds.length > 0 ? true : isUnknown ? null : false,
      });
    },

    endTransaction: async (outcome) => {
      const { openTransactionDatabaseIds, activeDatabaseId } = get();
      const databaseIds = openTransactionDatabaseIds.length > 0 ? openTransactionDatabaseIds : [activeDatabaseId];
      for (const databaseId of databaseIds) {
        const connection = findDatabaseConnection(get().connection, get().addedDatabases, databaseId);
        if (!connection) continue;
        try {
          await executeSql(connection, TRANSACTION_END_STATEMENT[outcome], 1);
          get().notify("success", TRANSACTION_END_MESSAGE[outcome], findDatabaseName(get().addedDatabases, databaseId));
        } catch (rejection) {
          get().notify("error", `Could not ${outcome} the transaction.`, readSqlError(rejection).message);
        }
      }
      await get().refreshTransactionState();
    },

    runBlock: async (id, selection) => {
      const isConfirmed = await confirmRun([{ id, selection }]);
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
      const outstandingIds = new Set(
        get()
          .nodes.filter((node) => isOutstandingMigration(get(), node))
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
