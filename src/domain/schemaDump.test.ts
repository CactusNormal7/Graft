import { describe, expect, it } from "vitest";
import type { TableInfo } from "../types";
import { createEnumSql, orderByForeignKeys, schemaDumpSql } from "./schemaDump";

function table(name: string, references: string[] = [], extra: Partial<TableInfo> = {}): TableInfo {
  return {
    name,
    kind: "table",
    columns: [{ name: "id", data_type: "integer", notnull: true, pk: true }],
    foreign_keys: references.map((to_table) => ({ column: "id", to_table, to_column: "id" })),
    ...extra,
  };
}

const names = (tables: TableInfo[]) => tables.map((candidate) => candidate.name);

describe("orderByForeignKeys", () => {
  it("puts a referenced table before the tables pointing at it", () => {
    const { ordered, cyclic } = orderByForeignKeys([table("orders", ["customers"]), table("customers")]);
    expect(names(ordered)).toEqual(["customers", "orders"]);
    expect(cyclic).toEqual([]);
  });

  it("ignores self-references and tables outside the schema", () => {
    const { ordered } = orderByForeignKeys([table("employees", ["employees", "elsewhere"])]);
    expect(names(ordered)).toEqual(["employees"]);
  });

  it("sets aside the tables of a foreign-key cycle", () => {
    const { ordered, cyclic } = orderByForeignKeys([table("a", ["b"]), table("b", ["a"]), table("c")]);
    expect(names(ordered)).toEqual(["c"]);
    expect(names(cyclic)).toEqual(["a", "b"]);
  });
});

describe("schemaDumpSql", () => {
  it("writes tables in dependency order, then views", () => {
    const sql = schemaDumpSql(
      [
        table("orders", ["customers"]),
        table("v_orders", [], { kind: "view", definition: "CREATE VIEW v_orders AS SELECT 1;;" }),
        table("customers"),
      ],
      "postgres",
    );
    expect(sql.indexOf('CREATE TABLE "customers"')).toBeLessThan(sql.indexOf('CREATE TABLE "orders"'));
    expect(sql).toContain("CREATE VIEW v_orders AS SELECT 1;\n");
    expect(sql.startsWith("-- Rebuilt from the schema.\n")).toBe(true);
  });

  it("creates the enum types before the tables using them", () => {
    const status = { name: "status", schema: "public", values: ["open", "it's done"] };
    const sql = schemaDumpSql([table("orders")], "postgres", [status]);
    expect(sql.indexOf("CREATE TYPE")).toBeLessThan(sql.indexOf("CREATE TABLE"));
    expect(createEnumSql(status)).toBe(`CREATE TYPE "status" AS ENUM ('open', 'it''s done');`);
  });

  it("notes a view whose definition the server did not share", () => {
    const sql = schemaDumpSql([table("v_secret", [], { kind: "view" })], "mysql");
    expect(sql).toContain("-- View v_secret: its definition is not readable with this user.");
  });

  it("explains the tables of a foreign-key cycle", () => {
    const sql = schemaDumpSql([table("a", ["b"]), table("b", ["a"])], "sqlite");
    expect(sql).toContain("reference each other");
    expect(sql).toContain("CHECK constraints are not included");
  });
});
