import { describe, expect, it } from "vitest";
import type { QueryResult } from "../types";
import { isRunConditionMet, nextRunCondition, shouldRunBlock, type RunOutcome } from "./runConditions";

function rows(count: number): QueryResult {
  return {
    columns: ["id"],
    rows: Array.from({ length: count }, (_, index) => [index]),
    rows_affected: 0,
    elapsed_ms: 1,
  };
}

function changed(count: number): QueryResult {
  return { columns: [], rows: [], rows_affected: count, elapsed_ms: 1 };
}

describe("run conditions", () => {
  it("counts returned rows, or changed rows for a statement without result", () => {
    expect(isRunConditionMet("ifRows", rows(2))).toBe(true);
    expect(isRunConditionMet("ifRows", rows(0))).toBe(false);
    expect(isRunConditionMet("ifNoRows", rows(0))).toBe(true);
    expect(isRunConditionMet("ifRows", changed(3))).toBe(true);
    expect(isRunConditionMet("ifNoRows", changed(0))).toBe(true);
    expect(isRunConditionMet(undefined, rows(0))).toBe(true);
  });

  it("cycles always → if rows → if no rows → always", () => {
    expect(nextRunCondition(undefined)).toBe("ifRows");
    expect(nextRunCondition("ifRows")).toBe("ifNoRows");
    expect(nextRunCondition("ifNoRows")).toBeUndefined();
  });

  it("skips a block whose condition fails or that follows a skipped block", () => {
    const outcomes = new Map<string, RunOutcome>([
      ["check", { isSkipped: false, result: rows(1) }],
      ["skipped", { isSkipped: true }],
    ]);
    expect(shouldRunBlock([{ source: "check", condition: "ifRows" }], outcomes)).toBe(true);
    expect(shouldRunBlock([{ source: "check", condition: "ifNoRows" }], outcomes)).toBe(false);
    expect(shouldRunBlock([{ source: "skipped" }], outcomes)).toBe(false);
    expect(shouldRunBlock([{ source: "outside-the-run", condition: "ifRows" }], outcomes)).toBe(true);
    expect(shouldRunBlock([], outcomes)).toBe(true);
  });
});
