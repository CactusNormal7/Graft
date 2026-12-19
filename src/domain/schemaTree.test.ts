import { describe, expect, it } from "vitest";
import type { TableInfo } from "../types";
import { describeTriggerTiming, groupTablesBySchema, nameWithinSchema } from "./schemaTree";

function table(name: string, schema?: string): TableInfo {
  return { name, schema, kind: "table", columns: [], foreign_keys: [] };
}

describe("schema tree", () => {
  it("lists the search_path schemas first, then the others alphabetically", () => {
    const groups = groupTablesBySchema([
      table("audit.events", "audit"),
      table("orders", "public"),
      table("archive.orders", "archive"),
      table("customers", "public"),
    ]);
    expect(groups.map((group) => group.schema)).toEqual(["public", "archive", "audit"]);
    expect(groups[0].tables.map(nameWithinSchema)).toEqual(["customers", "orders"]);
    expect(groups[1].isOnSearchPath).toBe(false);
  });

  it("shows a qualified table by its own name under its schema", () => {
    expect(nameWithinSchema(table("archive.orders", "archive"))).toBe("orders");
    expect(nameWithinSchema(table("orders"))).toBe("orders");
  });

  it("describes when a trigger fires", () => {
    expect(describeTriggerTiming({ timing: "BEFORE", events: ["INSERT", "UPDATE"] })).toBe("BEFORE INSERT OR UPDATE");
  });

  it("makes one group without a schema for SQLite and MySQL", () => {
    const groups = groupTablesBySchema([table("b"), table("a")]);
    expect(groups).toHaveLength(1);
    expect(groups[0].schema).toBeNull();
    expect(groups[0].tables.map((entry) => entry.name)).toEqual(["a", "b"]);
  });
});
