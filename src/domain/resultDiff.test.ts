import { describe, expect, it } from "vitest";
import type { QueryResult } from "../types";
import type { Cell } from "./resultShape";
import { diffResults, summarizeDiff } from "./resultDiff";

const result = (columns: string[], rows: Cell[][]): QueryResult => ({
  columns,
  rows,
  rows_affected: 0,
  elapsed_ms: 1,
  total_rows: rows.length,
  truncated: false,
});

describe("diffResults", () => {
  const baseline = result(
    ["id", "name"],
    [
      [1, "Ada"],
      [2, "Linus"],
      [3, "Grace"],
    ],
  );
  const latest = result(
    ["id", "name"],
    [
      [1, "Ada"],
      [3, "Grace Hopper"],
      [4, "Edsger"],
    ],
  );

  it("matches rows by primary key: added, removed and changed cells", () => {
    const diff = diffResults(baseline, latest, [0])!;
    expect([...diff.addedRowIndexes]).toEqual([2]);
    expect(diff.removedRows).toEqual([[2, "Linus"]]);
    expect(diff.changedCellsByRow).toEqual(new Map([[1, new Map([[1, "Grace"]])]]));
    expect(summarizeDiff(diff)).toBe("+1 row, −1 row, 1 changed");
  });

  it("without a key, compares whole rows and counts duplicates", () => {
    const diff = diffResults(result(["n"], [[1], [1]]), result(["n"], [[1], [2]]))!;
    expect([...diff.addedRowIndexes]).toEqual([1]);
    expect(diff.removedRows).toEqual([[1]]);
    expect(summarizeDiff(diffResults(baseline, baseline)!)).toBe("No change");
  });

  it("refuses to compare results with other columns", () => {
    expect(diffResults(baseline, result(["id"], [[1]]))).toBeNull();
  });
});
