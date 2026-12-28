import { describe, expect, it } from "vitest";
import { NO_OPAQUE_COLUMNS } from "./opaqueCells";
import {
  columnRefusal,
  duplicatedCells,
  editedCellValue,
  resolveRowTarget,
  rowRefusal,
  selectRowSql,
  type RowTarget,
} from "./rowSql";
import { col, table, usersReviews } from "../test/schema";
import type { DbSchema } from "../types";
import type { DbEngine } from "./connections";

/** What `SELECT columns FROM tableName` returns. */
function resultOf(tableName: string, columns: string[]) {
  return { columns, source: { sql: `SELECT ${columns.join(", ")} FROM ${tableName}` } };
}

function targetOf(tableName: string, columns: string[], schema = usersReviews, dialect: DbEngine = "sqlite"): RowTarget {
  const resolved = resolveRowTarget(resultOf(tableName, columns), schema, dialect);
  if (!resolved.ok) throw new Error(resolved.reason);
  return resolved.target;
}

describe("resolveRowTarget", () => {
  it("resolves a single-table result that includes the primary key", () => {
    expect(targetOf("users", ["id", "name"])).toEqual({
      table: "users",
      columns: usersReviews[0].columns,
      keyIndexes: [0],
      uniqueKeys: [[0]],
      selfReferences: [],
      generatedKey: true,
      dialect: "sqlite",
    });
  });

  it("trusts the introspected generated flag over the type name", () => {
    const schema = [table("orders", [{ ...col("id", "bigint", true), generated: true }, col("total")])];
    expect(targetOf("orders", ["id", "total"], schema, "postgres").generatedKey).toBe(true);
  });

  it("refuses results it can't map safely", () => {
    const reason = (tableName: string, columns: string[], schema: DbSchema = usersReviews) => {
      const resolved = resolveRowTarget(resultOf(tableName, columns), schema, "sqlite");
      return resolved.ok ? null : resolved.reason;
    };
    expect(reason("users", ["name"])).toMatch(/Select the primary key \(id\)/);
    expect(reason("users u JOIN reviews r", ["id", "body"])).toMatch(/joins several tables/);
    expect(reason("users", ["id", "id"])).toMatch(/duplicate/);
    expect(reason("t", ["a"], [table("t", [col("a")])])).toMatch(/no declared primary key/);
    expect(reason("users", ["id", "age"])).toMatch(/"age" isn't a column of "users"/);
    expect(reason("files", ["id"], [table("files", [col("id", "BLOB", true)])])).toMatch(/binary/);
  });

  it("tells apart two tables with the same columns by the query", () => {
    const schema = [table("a", [col("id", "INTEGER", true)]), table("b", [col("id", "INTEGER", true)])];
    expect(targetOf("b", ["id"], schema).table).toBe("b");
  });

  it("handles composite keys", () => {
    const schema = [table("m", [col("a", "TEXT", true), col("b", "TEXT", true), col("v")])];
    const target = targetOf("m", ["v", "b", "a"], schema);
    expect(target.generatedKey).toBe(false);
    expect(selectRowSql(target, ["x", "B", "A"], ["v", "b", "a"])).toBe(
      `SELECT * FROM "m" WHERE "a" = 'A' AND "b" = 'B';`,
    );
  });

  it("lists the unique indexes the result shows in full, and the table's links to itself", () => {
    const staff = {
      ...table(
        "staff",
        [col("id", "INTEGER", true), col("email"), col("team"), col("manager_id", "INTEGER")],
        [{ column: "manager_id", to_table: "staff", to_column: "" }],
      ),
      indexes: [
        { name: "one_email", columns: ["email"], unique: true, primary: false },
        { name: "email_in_team", columns: ["email", "team"], unique: true, primary: false },
        { name: "by_team", columns: ["team"], unique: false, primary: false },
      ],
    };
    const target = targetOf("staff", ["id", "email", "manager_id"], [staff]);
    expect(target.uniqueKeys).toEqual([[0], [1]]);
    expect(target.selfReferences).toEqual([{ columnIndex: 2, referencedIndex: 0 }]);
  });
});

describe("a row's own statement", () => {
  it("quotes names the way the database does", () => {
    const target = targetOf("users", ["id", "name"], usersReviews, "mysql");
    expect(selectRowSql(target, [3, "x"], ["id", "name"])).toBe("SELECT * FROM `users` WHERE `id` = 3;");
  });

  it("matches a NULL key with IS NULL", () => {
    const target = targetOf("users", ["id", "name"]);
    expect(selectRowSql(target, [null, "x"], ["id", "name"])).toBe(`SELECT * FROM "users" WHERE "id" IS NULL;`);
  });
});

function filesTarget() {
  const size = { ...col("size", "INTEGER"), computed: true };
  const schema = [table("files", [col("name", "TEXT", true), col("content", "BLOB"), size, col("note")])];
  return targetOf("files", ["name", "content", "size", "note"], schema);
}

describe("what can't be edited", () => {
  const target = filesTarget();

  it("refuses a row its key doesn't lead back to", () => {
    expect(rowRefusal(target, ["a", null, null, null], NO_OPAQUE_COLUMNS)).toBeNull();
    expect(rowRefusal(target, [null, null, null, null], NO_OPAQUE_COLUMNS)).toContain("key (name) is NULL");
    expect(rowRefusal(target, ["<3 bytes>", null, null, null], new Set([0]))).toContain("can't be read exactly");
  });

  it("refuses a computed column", () => {
    expect(columnRefusal(target, 0)).toBeNull();
    expect(columnRefusal(target, 2)).toContain('computes "size"');
  });
});

describe("duplicatedCells", () => {
  it("leaves a generated key to the database", () => {
    expect(duplicatedCells(targetOf("users", ["id", "name"]), [3, "o'neil"], NO_OPAQUE_COLUMNS).values).toEqual({
      1: "o'neil",
    });
  });

  it("keeps a key the database can't assign, for the user to change", () => {
    const schema = [table("tags", [col("code", "TEXT", true), col("label")])];
    const target = targetOf("tags", ["code", "label"], schema);
    expect(duplicatedCells(target, ["fr", "French"], NO_OPAQUE_COLUMNS).values).toEqual({ 0: "fr", 1: "French" });
  });

  it("leaves out computed columns, and labels standing for a value", () => {
    const target = filesTarget();
    expect(duplicatedCells(target, ["a", "<3 bytes>", 3, "<3 bytes>"], new Set([1]))).toEqual({
      values: { 0: "a", 3: "<3 bytes>" },
      notCopiedColumns: [1],
    });
  });
});

describe("editedCellValue", () => {
  it("keeps a number a number, and everything else text", () => {
    expect(editedCellValue("42.5", 7)).toBe(42.5);
    expect(editedCellValue("n/a", 7)).toBe("n/a");
    expect(editedCellValue("", 7)).toBe("");
    expect(editedCellValue("42", "old text")).toBe("42");
    expect(editedCellValue("Ada", null)).toBe("Ada");
  });

  it("reads the column's type when the cell was empty", () => {
    expect(editedCellValue("42", null, "INTEGER")).toBe(42);
    expect(editedCellValue("42", null, "varchar(20)")).toBe("42");
    expect(editedCellValue("true", null, "boolean")).toBe(true);
    expect(editedCellValue("0", true, "tinyint(1)")).toBe(0);
  });

  it("never rounds a number JavaScript can't hold", () => {
    expect(editedCellValue("9007199254740993", 1, "bigint")).toBe("9007199254740993");
    expect(editedCellValue("0.12345678901234567890", 1, "numeric(30,20)")).toBe("0.12345678901234567890");
  });

  it("gives a multi-line text its own line endings back", () => {
    expect(editedCellValue("a\nb", "a\r\nc")).toBe("a\r\nb");
    expect(editedCellValue("a\nb", "a\nc")).toBe("a\nb");
  });
});
