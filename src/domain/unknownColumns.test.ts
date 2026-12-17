import { describe, expect, it } from "vitest";
import type { TableInfo } from "../types";
import { findUnknownColumns } from "./unknownColumns";

const table = (name: string, columns: string[]): TableInfo => ({
  name,
  kind: "table",
  columns: columns.map((column) => ({ name: column, data_type: "INTEGER", notnull: false, pk: false })),
  foreign_keys: [],
});
const tables = [table("orders", ["id", "total", "customer_id"]), table("customers", ["id", "name"])];
const unknownColumns = (sql: string) =>
  findUnknownColumns(sql, tables).map((found) => `${found.table}.${found.column}`);

describe("unknown columns", () => {
  it("flags a misspelt column behind a table name or an alias, at its place", () => {
    const sql = "SELECT o.totl, customers.nam FROM orders o JOIN customers ON customers.id = o.customer_id";
    expect(unknownColumns(sql)).toEqual(["orders.totl", "customers.nam"]);
    expect(findUnknownColumns(sql, tables)[0]).toMatchObject({ from: 9, to: 13 });
  });

  it("accepts real columns, in any case, and AS aliases", () => {
    expect(unknownColumns("SELECT C.Name FROM customers AS c")).toEqual([]);
  });

  it("leaves alone what it cannot resolve", () => {
    expect(unknownColumns("SELECT x.anything, excluded.total, public.orders FROM unknown_table x")).toEqual([]);
    expect(unknownColumns("SELECT pg_catalog.now(), o.total FROM orders o")).toEqual([]);
    expect(unknownColumns("SELECT 'o.nope' -- o.nope\nFROM orders o")).toEqual([]);
  });

  it("drops an alias used for two different tables", () => {
    expect(unknownColumns("SELECT t.name FROM orders t; SELECT t.name FROM customers t")).toEqual([]);
  });
});
