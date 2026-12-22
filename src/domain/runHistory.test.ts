import { describe, expect, it } from "vitest";
import { MAX_RUN_HISTORY, summarizeRun, withRunRecord, type RunRecord } from "./runHistory";

function record(fields: Partial<RunRecord> = {}): RunRecord {
  return {
    ranAt: "2026-12-17T10:00:00.000Z",
    sql: "SELECT 1",
    status: "success",
    elapsedMs: 8,
    rowCount: null,
    rowsAffected: null,
    error: null,
    ...fields,
  };
}

describe("run history", () => {
  it("keeps the newest run first, up to a limit", () => {
    let history: RunRecord[] = [];
    for (let run = 0; run < MAX_RUN_HISTORY + 5; run += 1) history = withRunRecord(history, record({ elapsedMs: run }));
    expect(history).toHaveLength(MAX_RUN_HISTORY);
    expect(history[0].elapsedMs).toBe(MAX_RUN_HISTORY + 4);
  });

  it("summarizes rows returned, rows changed and errors", () => {
    expect(summarizeRun(record({ rowCount: 12 }))).toBe("12 rows · 8 ms");
    expect(summarizeRun(record({ rowCount: 1 }))).toBe("1 row · 8 ms");
    expect(summarizeRun(record({ rowsAffected: 3 }))).toBe("3 rows affected · 8 ms");
    expect(summarizeRun(record({ status: "error", error: "boom" }))).toBe("Error · 8 ms");
  });
});
