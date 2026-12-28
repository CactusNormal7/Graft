import { describe, expect, it } from "vitest";
import type { TableInfo } from "../types";
import { tableStatementSql } from "./tableSql";

const orders: TableInfo = {
  name: "orders",
  kind: "table",
  columns: [
    { name: "id", data_type: "INTEGER", notnull: false, pk: true, generated: true },
    { name: "customer_id", data_type: "INTEGER", notnull: true, pk: false },
    { name: "total", data_type: "REAL", notnull: false, pk: false, default: "0" },
  ],
  foreign_keys: [{ column: "customer_id", to_table: "customers", to_column: "id" }],
  indexes: [
    { name: "orders_pkey", columns: ["id"], unique: true, primary: true },
    { name: "orders_by_customer", columns: ["customer_id"], unique: false, primary: false },
  ],
};

describe("table statement templates", () => {
  it("selects every column, quoted for the engine", () => {
    expect(tableStatementSql(orders, "select", "mysql")).toBe(
      "SELECT\n  `id`,\n  `customer_id`,\n  `total`\nFROM `orders`\nLIMIT 100;",
    );
  });

  it("inserts the columns the database does not fill, and says what each needs", () => {
    expect(tableStatementSql(orders, "insert", "sqlite")).toBe(
      'INSERT INTO "orders" (\n  "customer_id",\n  "total"\n) VALUES (\n' +
        "  NULL, -- customer_id: INTEGER, required\n  NULL -- total: REAL\n);",
    );
  });

  it("writes UPDATE and DELETE that match no row until the key is set", () => {
    const update = tableStatementSql(orders, "update", "postgres");
    expect(update).toContain('SET\n  "customer_id" = NULL, -- INTEGER\n  "total" = NULL -- REAL\n');
    expect(update).toContain('WHERE "id" = NULL;');
    expect(tableStatementSql(orders, "delete", "postgres")).toMatch(/^DELETE FROM "orders"\n--.*\nWHERE "id" = NULL;$/);
  });

  it("keys on every column when the table has no primary key", () => {
    const log: TableInfo = { ...orders, columns: orders.columns.map((column) => ({ ...column, pk: false })) };
    expect(tableStatementSql(log, "delete", "sqlite")).toContain(
      'WHERE "id" = NULL AND "customer_id" = NULL AND "total" = NULL;',
    );
  });

  it("adds the CHECK constraints a server lists", () => {
    const checked: TableInfo = { ...orders, checks: ["CHECK (total >= 0)"] };
    const sql = tableStatementSql(checked, "create", "postgres");
    expect(sql).toContain('  FOREIGN KEY ("customer_id") REFERENCES "customers" ("id"),\n  CHECK (total >= 0)\n);');
    expect(sql.split("\n")[0]).toBe("-- Rebuilt from the schema.");
  });

  it("names the computed columns it writes as ordinary ones", () => {
    const total = { ...orders.columns[2], computed: true };
    const computed: TableInfo = { ...orders, columns: [...orders.columns.slice(0, 2), total] };
    const [, note] = tableStatementSql(computed, "create", "postgres").split("\n");
    expect(note).toBe('-- Written as ordinary columns, though the database computes them: "orders"."total".');
  });

  it("rebuilds the CREATE TABLE with keys and indexes", () => {
    expect(tableStatementSql(orders, "create", "sqlite")).toBe(
      [
        "-- Rebuilt from the schema: CHECK constraints are not included.",
        'CREATE TABLE "orders" (',
        '  "id" INTEGER,',
        '  "customer_id" INTEGER NOT NULL,',
        '  "total" REAL DEFAULT 0,',
        '  PRIMARY KEY ("id"),',
        '  FOREIGN KEY ("customer_id") REFERENCES "customers" ("id")',
        ");",
        'CREATE INDEX "orders_by_customer" ON "orders" ("customer_id");',
      ].join("\n"),
    );
  });
});
