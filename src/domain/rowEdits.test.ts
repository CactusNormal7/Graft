import { describe, expect, it } from "vitest";
import {
  NO_ROW_EDITS,
  addRow,
  countRowEdits,
  deleteRow,
  describeRowEdits,
  editedRow,
  restoreRow,
  revertCell,
  revertRowCells,
  setCell,
  totalRowEdits,
  updatedRowIndexes,
} from "./rowEdits";
import type { Cell } from "./resultShape";

const rows: Cell[][] = [
  [1, "Ada", null],
  [2, "Bob", ""],
];

describe("changing cells", () => {
  it("counts each cell once, however often it changes", () => {
    let edits = setCell(NO_ROW_EDITS, 0, 1, "A", rows);
    edits = setCell(edits, 0, 1, "B", rows);
    edits = setCell(edits, 0, 2, "x", rows);
    expect(countRowEdits(edits)).toMatchObject({ changedCells: 2, updatedRows: 1, total: 2 });
    expect(editedRow(rows[0], edits.changedCells[0])).toEqual([1, "B", "x"]);
  });

  it("forgets a cell back to the value the database holds", () => {
    const edits = setCell(NO_ROW_EDITS, 0, 1, "A", rows);
    expect(setCell(edits, 0, 1, "Ada", rows)).toEqual(NO_ROW_EDITS);
    expect(revertCell(edits, 0, 1)).toEqual(NO_ROW_EDITS);
    expect(revertRowCells(edits, 0)).toEqual(NO_ROW_EDITS);
  });

  it("tells NULL from the empty text", () => {
    expect(countRowEdits(setCell(NO_ROW_EDITS, 0, 2, "", rows)).total).toBe(1);
    expect(countRowEdits(setCell(NO_ROW_EDITS, 1, 2, null, rows)).total).toBe(1);
    expect(countRowEdits(setCell(NO_ROW_EDITS, 0, 2, null, rows)).total).toBe(0);
  });
});

describe("deleting rows", () => {
  it("only deletes a row that was also changed, and gives its changes back when kept", () => {
    const changed = setCell(NO_ROW_EDITS, 1, 1, "Bobby", rows);
    const deleted = deleteRow(deleteRow(changed, 1), 1);
    expect(updatedRowIndexes(deleted)).toEqual([]);
    expect(countRowEdits(deleted)).toMatchObject({ changedCells: 0, deletedRows: 1, total: 1 });
    expect(restoreRow(deleted, 1)).toEqual(changed);
  });
});

describe("adding rows", () => {
  it("fills, blanks and removes an added row", () => {
    const [row] = addRow(NO_ROW_EDITS).addedRows;
    const filled = setCell(addRow(NO_ROW_EDITS), row.id, 1, null, rows);
    expect(filled.addedRows[0].values).toEqual({ 1: null });
    expect(revertCell(filled, row.id, 1).addedRows[0].values).toEqual({});
    expect(deleteRow(filled, row.id)).toEqual(NO_ROW_EDITS);
  });

  it("never gives a new row the id of another", () => {
    let edits = addRow(addRow(NO_ROW_EDITS));
    edits = addRow(deleteRow(edits, edits.addedRows[0].id));
    expect(new Set(edits.addedRows.map((row) => row.id)).size).toBe(2);
  });
});

it("sums up the changes in words", () => {
  let edits = setCell(NO_ROW_EDITS, 0, 1, "A", rows);
  edits = addRow(addRow(deleteRow(edits, 1)));
  expect(describeRowEdits(edits)).toBe("1 cell in 1 row, 2 rows added, 1 row deleted");
  expect(totalRowEdits({ 0: edits, 2: addRow(NO_ROW_EDITS) })).toBe(5);
  expect(totalRowEdits(undefined)).toBe(0);
});
