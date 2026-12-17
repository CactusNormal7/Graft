import { describe, expect, it } from "vitest";
import type { TableInfo } from "../types";
import { findHoveredTable, summarizeTable, wordAt } from "./tableHover";

const orders: TableInfo = {
  name: "orders",
  kind: "table",
  columns: [
    { name: "id", data_type: "INTEGER", notnull: true, pk: true },
    { name: "customer_id", data_type: "INTEGER", notnull: true, pk: false },
  ],
  foreign_keys: [{ column: "customer_id", to_table: "customers", to_column: "id" }],
};

describe("table hover", () => {
  it("finds the qualified name under the pointer", () => {
    const sql = 'SELECT * FROM public."orders" o';
    expect(wordAt(sql, sql.indexOf("rders"))).toEqual({ from: 14, to: 29, text: 'public."orders"' });
    expect(wordAt(sql, 6)).toEqual({ from: 0, to: 6, text: "SELECT" });
    expect(wordAt("a  b", 2)).toBeNull();
  });

  it("matches the table regardless of case and schema", () => {
    expect(findHoveredTable('public."ORDERS"', [orders])).toBe(orders);
    expect(findHoveredTable("order", [orders])).toBeUndefined();
  });

  it("lists columns with keys and references", () => {
    expect(summarizeTable(orders)).toEqual({
      title: "orders · table, 2 column(s)",
      columns: [
        { name: "id", type: "integer", isPrimaryKey: true, references: null },
        { name: "customer_id", type: "integer", isPrimaryKey: false, references: "customers.id" },
      ],
      hiddenColumnCount: 0,
    });
  });
});
