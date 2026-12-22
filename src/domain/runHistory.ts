/**
 * The runs of a block, newest first: what SQL ran, when, and how it went.
 * Kept for the session only: saving it would change the project file on
 * every run and spoil its diffs.
 *
 * Pure module: no React, no store, no Tauri.
 */

export interface RunRecord {
  /** ISO timestamp of the start of the run. */
  ranAt: string;
  /** The SQL as written in the block (before `{{favorite}}` expansion). */
  sql: string;
  /** Only a selection of the block ran: `sql` is that part, not the block. */
  isSelection?: boolean;
  status: "success" | "error";
  elapsedMs: number;
  /** Rows returned, for a statement that returns rows. */
  rowCount: number | null;
  rowsAffected: number | null;
  error: string | null;
}

export const MAX_RUN_HISTORY = 20;

export function withRunRecord(history: RunRecord[] | undefined, record: RunRecord): RunRecord[] {
  return [record, ...(history ?? [])].slice(0, MAX_RUN_HISTORY);
}

/** "12 rows · 8 ms", "3 rows affected · 2 ms", "Error · 5 ms". */
export function summarizeRun(record: RunRecord): string {
  const duration = `${record.elapsedMs} ms`;
  if (record.status === "error") return `Error · ${duration}`;
  if (record.rowCount !== null) return `${record.rowCount} ${plural(record.rowCount, "row")} · ${duration}`;
  const affected = record.rowsAffected ?? 0;
  return `${affected} ${plural(affected, "row")} affected · ${duration}`;
}

function plural(count: number, noun: string): string {
  return count === 1 ? noun : `${noun}s`;
}
