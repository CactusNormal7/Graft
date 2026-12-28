import { describe, expect, it } from "vitest";
import { col, table } from "../test/schema";
import type { TableInfo } from "../types";
import type { DbEngine } from "./connections";
import type { Cell } from "./resultShape";
import { NO_ROW_EDITS, addRow, deleteRow, setCell, type RowEdits } from "./rowEdits";
import { NO_CHANGES_SQL, rowEditsSql } from "./rowEditsSql";
import { resolveRowTarget } from "./rowSql";
import { isTransactionScript } from "./transactionScript";

const people: TableInfo = {
  ...table("people", [col("id", "INTEGER", true), col("name"), col("email")]),
  indexes: [{ name: "one_email", columns: ["email"], unique: true, primary: false }],
};
const peopleRows: Cell[][] = [
  [1, "Ada", "a@x"],
  [2, "Bob", "b@x"],
  [3, "Cy", null],
];

function scriptFor(edits: RowEdits, source = people, rows = peopleRows, dialect: DbEngine = "sqlite"): string {
  const columns = source.columns.map((column) => column.name);
  const target = resolveRowTarget({ columns, source: { sql: `SELECT * FROM ${source.name}` } }, [source], dialect);
  if (!target.ok) throw new Error(target.reason);
  return rowEditsSql(target.target, columns, rows, edits);
}

/** The statements between BEGIN and COMMIT. */
function statementsFor(...parameters: Parameters<typeof scriptFor>): string[] {
  const lines = scriptFor(...parameters).trimEnd().split("\n");
  return lines.slice(lines.indexOf("BEGIN;") + 1, lines.indexOf("COMMIT;"));
}

describe("rowEditsSql", () => {
  it("writes one transaction, with one UPDATE per row", () => {
    let edits = setCell(NO_ROW_EDITS, 0, 1, "O'Neil", peopleRows);
    edits = setCell(edits, 0, 2, null, peopleRows);
    edits = setCell(edits, 1, 1, "", peopleRows);
    const sql = scriptFor(edits);
    expect(isTransactionScript(sql)).toBe(true);
    expect(sql).toBe(
      [
        "-- people: 3 cells in 2 rows.",
        "-- If one statement fails, none is applied.",
        "BEGIN;",
        `UPDATE "people" SET "name" = 'O''Neil', "email" = NULL WHERE "id" = 1;`,
        `UPDATE "people" SET "name" = '' WHERE "id" = 2;`,
        "COMMIT;",
        "",
      ].join("\n"),
    );
  });

  it("only deletes a row changed then deleted", () => {
    const edits = deleteRow(setCell(NO_ROW_EDITS, 1, 1, "Bobby", peopleRows), 1);
    expect(statementsFor(edits)).toEqual([`DELETE FROM "people" WHERE "id" = 2;`]);
  });

  it("leaves the columns of a new row without a value to the database", () => {
    expect(statementsFor(addRow(NO_ROW_EDITS, { 1: "Dee", 2: null }))).toEqual([
      `INSERT INTO "people" ("name", "email") VALUES ('Dee', NULL);`,
    ]);
    expect(statementsFor(addRow(NO_ROW_EDITS))).toEqual([`INSERT INTO "people" DEFAULT VALUES;`]);
    expect(statementsFor(addRow(NO_ROW_EDITS), people, peopleRows, "mysql")).toEqual(["INSERT INTO `people` () VALUES ();"]);
  });

  it("finds a row whose key changes by its old key", () => {
    const memberships = table("memberships", [col("team", "TEXT", true), col("member", "TEXT", true), col("role")]);
    const rows = [["a", "ann", "lead"]];
    const edits = setCell(setCell(NO_ROW_EDITS, 0, 0, "b", rows), 0, 2, "dev", rows);
    expect(statementsFor(edits, memberships, rows)).toEqual([
      `UPDATE "memberships" SET "team" = 'b', "role" = 'dev' WHERE "team" = 'a' AND "member" = 'ann';`,
    ]);
  });

  it("frees a unique value before another row takes it", () => {
    let edits = setCell(NO_ROW_EDITS, 0, 2, "b@x", peopleRows);
    edits = setCell(edits, 1, 2, "new@x", peopleRows);
    edits = addRow(edits, { 1: "Dee", 2: "a@x" });
    expect(statementsFor(edits).map((statement) => statement.match(/'[^']*@x'/)?.[0])).toEqual([
      "'new@x'",
      "'b@x'",
      "'a@x'",
    ]);
  });

  it("still writes both sides of a swap, which has no order without conflict", () => {
    let edits = setCell(NO_ROW_EDITS, 0, 2, "b@x", peopleRows);
    edits = setCell(edits, 1, 2, "a@x", peopleRows);
    expect(statementsFor(edits)).toHaveLength(2);
  });

  it("orders rows of a table linked to itself", () => {
    const staff = table(
      "staff",
      [col("id", "INTEGER", true), col("manager_id", "INTEGER")],
      [{ column: "manager_id", to_table: "staff", to_column: "id" }],
    );
    const rows = [
      [1, null],
      [2, 1],
      [3, 2],
    ];
    // The report goes, or moves, before its manager is deleted.
    const deletions = deleteRow(deleteRow(deleteRow(NO_ROW_EDITS, 0), 1), 2);
    expect(statementsFor(deletions, staff, rows).map((statement) => statement.slice(-2))).toEqual(["3;", "2;", "1;"]);
    const moved = setCell(deleteRow(NO_ROW_EDITS, 1), 2, 1, 1, rows);
    expect(statementsFor(moved, staff, rows)[0]).toMatch(/^UPDATE/);
    // A new manager comes before its new report.
    const added = addRow(addRow(NO_ROW_EDITS, { 0: 5, 1: 4 }), { 0: 4, 1: null });
    expect(statementsFor(added, staff, rows)[0]).toContain("(4, NULL)");
  });

  it("has nothing to run once every change is undone", () => {
    expect(scriptFor(NO_ROW_EDITS)).toBe(NO_CHANGES_SQL);
  });

  it("keeps a line break in a table's name out of the comment", () => {
    const odd = { ...people, name: "a\nb" };
    const columns = ["id", "name", "email"];
    const target = resolveRowTarget({ columns, source: { sql: 'SELECT * FROM "a\nb"' } }, [odd], "sqlite");
    if (!target.ok) throw new Error(target.reason);
    const sql = rowEditsSql(target.target, columns, peopleRows, deleteRow(NO_ROW_EDITS, 0));
    expect(sql.split("\n")[0]).toBe("-- a b: 1 row deleted.");
  });
});
