/**
 * Auto-refresh: a read-only block re-runs on its own every few seconds, to
 * watch something change (active sessions, locks, a queue's length, a
 * replication lag). For the session only: reopening a project never starts
 * queries by itself.
 *
 * A refresh stops on its own when it can no longer run safely or usefully:
 * the block is gone (deleted, another page or project), its SQL may now
 * write, or a run failed. A tick is skipped while the block is already
 * running, the window is hidden, or its result holds pending changes, which a
 * new result would replace.
 */
import { mayModifyDatabase } from "../../domain/sqlStatements";
import type { GraftState, SliceCreator } from "../graftState";
import { isSqlNode } from "../canvasModel";
import { isResultBeingEdited } from "../pendingRowEdits";

export interface AutoRefreshSlice {
  /** Seconds between two runs, per refreshing block. */
  autoRefreshSeconds: Record<string, number>;
  /** Re-run the block every `seconds` (refused for SQL that may write), or
   *  stop with null. */
  setAutoRefresh: (id: string, seconds: number | null) => void;
}

export const AUTO_REFRESH_CHOICES_SECONDS = [5, 30, 60] as const;
export const AUTO_REFRESH_WRITE_REFUSAL = "Only read-only SQL can refresh on its own.";
const MILLISECONDS_PER_SECOND = 1000;

type StopReason = "gone" | "writes" | "failed";
const STOP_MESSAGE: Record<Exclude<StopReason, "gone">, string> = {
  writes: "Auto-refresh stopped: the block's SQL may now change the database.",
  failed: "Auto-refresh stopped: the last run failed.",
};

/** Outside a webview (unit tests) there is no document, and nothing hides. */
function isWindowHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

function findRefreshedBlock(state: GraftState, id: string) {
  const node = state.nodes.find((candidate) => candidate.id === id);
  return node && isSqlNode(node) ? node : undefined;
}

export const createAutoRefreshSlice: SliceCreator<AutoRefreshSlice> = (set, get) => {
  const timers = new Map<string, ReturnType<typeof setInterval>>();

  const stop = (id: string, reason?: StopReason) => {
    clearInterval(timers.get(id));
    timers.delete(id);
    const stillRefreshing = { ...get().autoRefreshSeconds };
    delete stillRefreshing[id];
    set({ autoRefreshSeconds: stillRefreshing });
    if (reason && reason !== "gone") get().notify("info", STOP_MESSAGE[reason]);
  };

  const tick = async (id: string) => {
    const block = findRefreshedBlock(get(), id);
    if (!block) return stop(id, "gone");
    if (mayModifyDatabase(block.data.sql)) return stop(id, "writes");
    const isBusy = block.data.status === "running" || block.data.status === "queued";
    if (isBusy || isResultBeingEdited(get(), id) || isWindowHidden()) return;
    const hasSucceeded = await get().runBlock(id);
    if (!hasSucceeded && timers.has(id)) stop(id, "failed");
  };

  return {
    autoRefreshSeconds: {},

    setAutoRefresh: (id, seconds) => {
      if (timers.has(id)) stop(id);
      if (seconds === null) return;
      const block = findRefreshedBlock(get(), id);
      if (!block) return;
      if (mayModifyDatabase(block.data.sql)) {
        get().notify("info", AUTO_REFRESH_WRITE_REFUSAL);
        return;
      }
      timers.set(
        id,
        setInterval(() => void tick(id), seconds * MILLISECONDS_PER_SECOND),
      );
      set({ autoRefreshSeconds: { ...get().autoRefreshSeconds, [id]: seconds } });
      void tick(id);
    },
  };
};
