import { describe, expect, it } from "vitest";
import { opaqueColumnsByRow, rowsWithoutLabels } from "./opaqueCells";

describe("opaqueCells", () => {
  const rows = [
    [1, "<3 bytes>", "<3 bytes>"],
    [2, "<3 bytes>", "text"],
  ];

  it("finds the labels by row", () => {
    const byRow = opaqueColumnsByRow({ opaque_cells: [[0, 1], [0, 2]] });
    expect(byRow.get(0)).toEqual(new Set([1, 2]));
    expect(byRow.get(1)).toBeUndefined();
  });

  it("replaces the labels, not a text that reads like one", () => {
    expect(rowsWithoutLabels({ rows, opaque_cells: [[0, 1]] })).toEqual([
      [1, null, "<3 bytes>"],
      [2, "<3 bytes>", "text"],
    ]);
  });
});
