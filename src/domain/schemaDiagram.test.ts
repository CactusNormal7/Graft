import { describe, expect, it } from "vitest";
import type { TableInfo } from "../types";
import { TABLE_NODE_WIDTH, deriveForeignKeyLinks, estimatedTableHeight, layoutSchemaDiagram } from "./schemaDiagram";

function table(name: string, references: [string, string][] = []): TableInfo {
  return {
    name,
    kind: "table",
    columns: [{ name: "id", data_type: "INTEGER", notnull: true, pk: true }],
    foreign_keys: references.map(([column, toTable]) => ({ column, to_table: toTable, to_column: "id" })),
  };
}

const customers = table("customers");
const orders = table("orders", [["customer_id", "customers"]]);
const items = table("items", [
  ["order_id", "orders"],
  ["customer_id", "customers"],
]);

describe("schema diagram", () => {
  it("links the tables on the canvas joined by a foreign key, from the referencing table", () => {
    const onCanvas = [
      { id: "n-orders", table: "orders" },
      { id: "n-customers", table: "customers" },
    ];
    expect(deriveForeignKeyLinks(onCanvas, [customers, orders, items])).toEqual([
      { source: "n-orders", target: "n-customers", label: "customer_id → id" },
    ]);
  });

  it("puts referenced tables left of the tables that reference them", () => {
    const positions = layoutSchemaDiagram([items, orders, customers]);
    expect(positions.get("customers")!.x).toBe(0);
    expect(positions.get("orders")!.x).toBeGreaterThanOrEqual(TABLE_NODE_WIDTH);
    expect(positions.get("items")!.x).toBeGreaterThan(positions.get("orders")!.x);
  });

  it("stacks tables of the same column and survives a foreign-key cycle", () => {
    const left = table("a", [["b_id", "b"]]);
    const right = table("b", [["a_id", "a"]]);
    const positions = layoutSchemaDiagram([left, right, table("c")]);
    expect(positions.size).toBe(3);
    const atZero = [...positions.values()].filter((position) => position.x === 0);
    expect(atZero.map((position) => position.y).sort((a, b) => a - b)[1]).toBeGreaterThanOrEqual(
      estimatedTableHeight(left),
    );
  });
});
