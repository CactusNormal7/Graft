import { describe, expect, it, vi } from "vitest";
import {
  claudeRunSummary,
  findClaudeRunNews,
  isEditedSinceRun,
  mayHaveChangedStructure,
  onRunCutShort,
  recordsClaudeRun,
  shownOutcome,
  type ClaudeRun,
  type ClaudeRunOutcome,
} from "./claudeRun";
import { fingerprintSql } from "./migrationStatus";

const SQL = "UPDATE t SET a = 1 WHERE id = 1";

function run(outcome: ClaudeRunOutcome, startedAt = 0): ClaudeRun {
  return {
    outcome,
    startedAt,
    database: "Main (app.db)",
    sqlFingerprint: fingerprintSql(SQL),
    statements: [{ label: "UPDATE", rowsAffected: 1 }, { label: "CREATE TABLE" }],
  };
}

const page = (id: string, claudeRun?: ClaudeRun) => ({
  name: "Page 1",
  nodes: [{ id, type: "sqlBlock", data: { title: "Claude: UPDATE", sql: SQL, claudeRun } }],
});

describe("Claude's records", () => {
  it("fingerprints SQL as graft-mcp does", () => {
    // Same value as src-tauri/src/mcp/write_trace.rs.
    expect(fingerprintSql("SELECT 'é€😀'")).toBe("fbcdfe1d");
  });

  it("stay records until edited into a plain read", () => {
    const claudeRun = run("applied");
    expect(recordsClaudeRun({ sql: SQL, claudeRun })).toBe(true);
    expect(recordsClaudeRun({ sql: "UPDATE t SET a = 2 WHERE id = 1", claudeRun })).toBe(true);
    expect(recordsClaudeRun({ sql: "SELECT * FROM t", claudeRun })).toBe(false);
    expect(recordsClaudeRun({ sql: SQL })).toBe(false);
    expect(isEditedSinceRun({ sql: `${SQL}\n`, claudeRun })).toBe(false);
    expect(isEditedSinceRun({ sql: "SELECT * FROM t", claudeRun })).toBe(true);
  });

  it("say that the outcome of a run cut short is unknown", () => {
    expect(shownOutcome(run("running"), 10_000)).toBe("running");
    expect(shownOutcome(run("running"), 600_000)).toBe("unknown");
    expect(shownOutcome(run("applied"), 600_000)).toBe("applied");
  });

  it("turn unknown by themselves, unless no longer watched", () => {
    vi.useFakeTimers();
    try {
      const shown: ClaudeRunOutcome[] = [];
      const watch = (watched: ClaudeRun) => onRunCutShort(watched, () => shown.push(shownOutcome(watched)));
      const stillRunning = run("running", Date.now());
      const stop = watch(stillRunning);
      watch(stillRunning);
      watch(run("applied", Date.now()));
      vi.advanceTimersByTime(119_000);
      expect(shown).toEqual([]);
      stop();
      vi.advanceTimersByTime(600_000);
      expect(shown).toEqual(["unknown"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sum up what each statement did", () => {
    expect(claudeRunSummary(run("applied"))).toBe("UPDATE (1 row), CREATE TABLE");
  });

  it("tell whether they may have changed the structure", () => {
    expect(mayHaveChangedStructure(run("applied"))).toBe(true);
    expect(mayHaveChangedStructure(run("failed"))).toBe(false);
    const rowsOnly = { ...run("applied"), statements: [{ label: "UPDATE" }, { label: "WITH … DELETE" }] };
    expect(mayHaveChangedStructure(rowsOnly)).toBe(false);
    expect(mayHaveChangedStructure({ ...rowsOnly, statements: [{ label: "SELECT INTO" }] })).toBe(true);
    expect(mayHaveChangedStructure({ ...rowsOnly, statements: [{ label: "SELECT" }] })).toBe(false);
  });

  it("tell the runs that started and those that finished", () => {
    const started = findClaudeRunNews([page("other")], [page("other"), page("a", run("running"))]);
    expect(started).toEqual({ finished: [], hasStarted: true });
    const finished = findClaudeRunNews([page("a", run("running"))], [page("a", run("failed"))]);
    expect(finished.finished.map(({ run: { outcome } }) => outcome)).toEqual(["failed"]);
    expect(findClaudeRunNews([page("a", run("failed"))], [page("a", run("failed"))]).finished).toEqual([]);
  });
});
