import { describe, expect, it } from "vitest";
import {
  deleteRowSql,
  duplicateRowSql,
  resolveRowTarget,
  selectRowSql,
  updateCellSql,
  editedCellValue,
  type RowTarget,
} from "./rowSql";
import { col, table, usersReviews } from "../test/schema";
import type { DbEngine } from "./connections";

function targetOf(columns: string[], schema = usersReviews, dialect: DbEngine = "sqlite"): RowTarget {
  const resolved = resolveRowTarget(columns, schema, dialect);
  if (!resolved.ok) throw new Error(resolved.reason);
  return resolved.target;
}

describe("resolveRowTarget", () => {
  it("resolves a single-table result that includes the primary key", () => {
    expect(targetOf(["id", "name"])).toEqual({
      table: "users",
      keyIndexes: [0],
      generatedKey: true,
      dialect: "sqlite",
    });
  });

  it("trusts the introspected generated flag over the type name", () => {
    const schema = [table("orders", [{ ...col("id", "bigint", true), generated: true }, col("total")])];
    const target = targetOf(["id", "total"], schema, "postgres");
    expect(target.generatedKey).toBe(true);
    expect(duplicateRowSql(target, [7, 9.5], ["id", "total"])).toContain(
      `INSERT INTO "orders" ("total") VALUES (9.5);`,
    );
  });

  it("writes MySQL statements with backticks", () => {
    const target = targetOf(["id", "name"], usersReviews, "mysql");
    expect(deleteRowSql(target, [3, "x"], ["id", "name"])).toContain("DELETE FROM `users` WHERE `id` = 3;");
  });

  it("refuses results it can't map safely", () => {
    const reason = (columns: string[], schema = usersReviews) => {
      const r = resolveRowTarget(columns, schema, "sqlite");
      return r.ok ? null : r.reason;
    };
    expect(reason(["name"])).toMatch(/primary key/);
    expect(reason(["name", "body"])).toMatch(/single table/); // a join
    expect(reason(["id", "id"])).toMatch(/duplicate/);
    expect(reason(["a"], [table("t", [col("a")])])).toMatch(/no declared primary key/);
    expect(
      reason(["id"], [table("a", [col("id", "INTEGER", true)]), table("b", [col("id", "INTEGER", true)])]),
    ).toMatch(/Ambiguous/);
  });

  it("handles composite keys", () => {
    const schema = [table("m", [col("a", "TEXT", true), col("b", "TEXT", true), col("v")])];
    const t = targetOf(["v", "b", "a"], schema);
    expect(t.generatedKey).toBe(false);
    expect(selectRowSql(t, ["x", "B", "A"], ["v", "b", "a"])).toBe(
      `SELECT * FROM "m" WHERE "a" = 'A' AND "b" = 'B';`,
    );
  });
});

describe("row statements", () => {
  const columns = ["id", "name"];
  const t = targetOf(columns);
  const row = [3, "o'neil"];

  it("updates one cell by primary key", () => {
    expect(updateCellSql(t, row, columns, 1, null)).toContain(
      `UPDATE "users" SET "name" = NULL WHERE "id" = 3;`,
    );
  });

  it("deletes by primary key", () => {
    expect(deleteRowSql(t, row, columns)).toContain(`DELETE FROM "users" WHERE "id" = 3;`);
  });

  it("duplicates without a generated key", () => {
    expect(duplicateRowSql(t, row, columns)).toContain(
      `INSERT INTO "users" ("name") VALUES ('o''neil');`,
    );
  });

  it("keeps a non-generated key and says so", () => {
    const schema = [table("tags", [col("code", "TEXT", true), col("label")])];
    const sql = duplicateRowSql(targetOf(["code", "label"], schema), ["fr", "French"], ["code", "label"]);
    expect(sql).toContain("change it before running");
    expect(sql).toContain(`INSERT INTO "tags" ("code", "label") VALUES ('fr', 'French');`);
  });

  it("matches a NULL key with IS NULL", () => {
    expect(selectRowSql(t, [null, "x"], columns)).toBe(`SELECT * FROM "users" WHERE "id" IS NULL;`);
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
});
