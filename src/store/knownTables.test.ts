import { describe, expect, it } from "vitest";
import { createSqlNode } from "./canvasModel";
import { findBlockCreatingTable } from "./knownTables";

const block = (id: string, sql: string) => ({
  ...createSqlNode({ x: 0, y: 0 }, { title: id, blockType: "query", sql }),
  id,
});

describe("go to a table's definition", () => {
  const nodes = [
    block("schema", 'CREATE TABLE IF NOT EXISTS "Orders" (id INTEGER)'),
    block("report", "SELECT * FROM orders"),
  ];

  it("finds the block that creates the table, whatever the quoting or case", () => {
    expect(findBlockCreatingTable(nodes, "public.orders", "report")).toBe("schema");
  });

  it("does not send a block to itself, nor anywhere for an unknown table", () => {
    expect(findBlockCreatingTable(nodes, "orders", "schema")).toBeNull();
    expect(findBlockCreatingTable(nodes, "payments", "report")).toBeNull();
  });
});
