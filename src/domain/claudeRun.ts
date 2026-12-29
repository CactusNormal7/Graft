/**
 * Blocks that record what Claude ran on a database through graft-mcp's
 * `execute_write`: the SQL, and what came of it. graft-mcp writes them in the
 * project file (`src-tauri/src/mcp/write_trace.rs`), before the run and again
 * after it; Graft shows them and never changes that record.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { SqlBlockData } from "../types";
import { fingerprintSql } from "./migrationStatus";
import { mayModifyDatabase } from "./sqlStatements";

/** `running` is written before the SQL runs, the others once it is over. */
export type ClaudeRunOutcome = "running" | "applied" | "failed" | "unknown";

export interface ClaudeRunStatement {
  /** `UPDATE`, `CREATE TABLE`… */
  label: string;
  /** Absent for a change of structure, and when nothing was applied. */
  rowsAffected?: number;
}

export interface ClaudeRun {
  outcome: ClaudeRunOutcome;
  /** Unix time in milliseconds. */
  startedAt: number;
  /** Name and location of the database it ran on. */
  database: string;
  /** Fingerprint of the SQL that ran, to notice later edits. */
  sqlFingerprint: string;
  statements: ClaudeRunStatement[];
  elapsedMs?: number;
  error?: string;
}

interface ClaudeRunHolder {
  sql: string;
  claudeRun?: ClaudeRun;
}

/** Longer than graft-mcp lets a run last: past it, a run still marked as
 *  running was cut short, and nobody knows what it left. */
const LONGEST_RUN_MS = 2 * 60_000;

/** The outcome to show, which is unknown for a run cut short. */
export function shownOutcome(run: ClaudeRun, now: number = Date.now()): ClaudeRunOutcome {
  return run.outcome === "running" && now - run.startedAt > LONGEST_RUN_MS ? "unknown" : run.outcome;
}

/** Timers count from the start of the page, not from the clock: a little late
 *  is sure to be past the limit. */
const TIMER_MARGIN_MS = 1000;

/** Call back once a run still marked as running is over its limit, when
 *  `shownOutcome` changes by itself. Answers how to stop waiting. */
export function onRunCutShort(run: ClaudeRun, callback: () => void): () => void {
  if (shownOutcome(run) !== "running") return () => {};
  const timer = setTimeout(callback, run.startedAt + LONGEST_RUN_MS - Date.now() + TIMER_MARGIN_MS);
  return () => clearTimeout(timer);
}

export function isEditedSinceRun({ sql, claudeRun }: ClaudeRunHolder): boolean {
  return claudeRun !== undefined && claudeRun.sqlFingerprint !== fingerprintSql(sql);
}

/** Whether the block holds what Claude ran: running it again would change the
 *  database twice. Edited into a plain read, it is a block like any other. */
export function recordsClaudeRun(block: ClaudeRunHolder): boolean {
  return block.claudeRun !== undefined && (!isEditedSinceRun(block) || mayModifyDatabase(block.sql));
}

/** `UPDATE (3 rows), CREATE TABLE`. */
export function claudeRunSummary(run: ClaudeRun): string {
  return run.statements
    .map(({ label, rowsAffected }) =>
      rowsAffected === undefined ? label : `${label} (${rowsAffected} row${rowsAffected === 1 ? "" : "s"})`,
    )
    .join(", ");
}

const STRUCTURE_LABEL = /^(CREATE|ALTER|DROP|RENAME|SELECT INTO)\b/;

/** Whether the run may have changed the database's structure, and not only rows. */
export function mayHaveChangedStructure(run: ClaudeRun): boolean {
  return run.outcome !== "failed" && run.statements.some(({ label }) => STRUCTURE_LABEL.test(label));
}

/** A page, as far as its records are concerned. */
interface RecordedPage {
  name: string;
  nodes: { id: string; type?: string; data: unknown }[];
}

export interface FinishedRun {
  title: string;
  pageName: string;
  run: ClaudeRun;
}

/** What changed in Claude's records between two versions of the project. */
export interface ClaudeRunNews {
  /** Runs whose outcome was not known before. */
  finished: FinishedRun[];
  hasStarted: boolean;
}

export function findClaudeRunNews(before: RecordedPage[], after: RecordedPage[]): ClaudeRunNews {
  const outcomesBefore = new Map(recordedBlocks(before).map(({ id, run }) => [id, run.outcome]));
  const changed = recordedBlocks(after).filter(({ id, run }) => outcomesBefore.get(id) !== run.outcome);
  return {
    finished: changed
      .filter(({ run }) => run.outcome !== "running")
      .map(({ title, pageName, run }) => ({ title, pageName, run })),
    hasStarted: changed.some(({ run }) => run.outcome === "running"),
  };
}

function recordedBlocks(pages: RecordedPage[]): (FinishedRun & { id: string })[] {
  return pages.flatMap((page) =>
    page.nodes.flatMap((node) => {
      const { title, claudeRun } = node.data as Partial<SqlBlockData>;
      return claudeRun ? [{ id: node.id, title: title ?? "", pageName: page.name, run: claudeRun }] : [];
    }),
  );
}
