import { describe, expect, it } from "vitest";
import { filterRows, nextSort, sortRows } from "./resultRows";
import type { Cell } from "./resultShape";

const rows: Cell[][] = [
  ["Grace", 230, null],
  ["ada", 155.5, "UK"],
  ["Linus", 80, "FI"],
  ["item10", 2, "US"],
  ["item9", 1, "US"],
];

describe("result rows", () => {
  it("cycles a column through ascending, descending and unsorted", () => {
    const ascending = nextSort(null, 1);
    expect(ascending).toEqual({ columnIndex: 1, direction: "ascending" });
    expect(nextSort(ascending, 1)).toEqual({ columnIndex: 1, direction: "descending" });
    expect(nextSort({ columnIndex: 1, direction: "descending" }, 1)).toBeNull();
    expect(nextSort(ascending, 0)).toEqual({ columnIndex: 0, direction: "ascending" });
  });

  it("sorts numbers by value and text naturally, ignoring case", () => {
    expect(sortRows(rows, { columnIndex: 1, direction: "ascending" }).map((row) => row[1])).toEqual([
      1, 2, 80, 155.5, 230,
    ]);
    expect(sortRows(rows, { columnIndex: 0, direction: "ascending" }).map((row) => row[0])).toEqual([
      "ada",
      "Grace",
      "item9",
      "item10",
      "Linus",
    ]);
  });

  it("keeps NULLs last in both directions, and the original rows untouched", () => {
    const descending = sortRows(rows, { columnIndex: 2, direction: "descending" });
    expect(descending[descending.length - 1][0]).toBe("Grace");
    const ascending = sortRows(rows, { columnIndex: 2, direction: "ascending" });
    expect(ascending[ascending.length - 1][0]).toBe("Grace");
    expect(rows[0][0]).toBe("Grace");
  });

  it("keeps rows containing every word of the filter, in any cell", () => {
    expect(filterRows(rows, "us item1").map((row) => row[0])).toEqual(["item10"]);
    expect(filterRows(rows, "  ")).toBe(rows);
    expect(filterRows(rows, "null")).toHaveLength(1);
  });
});
