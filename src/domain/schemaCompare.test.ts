import { describe, expect, it } from "vitest";
import type { ColumnInfo, TableInfo } from "../types";
import { compareSchemas } from "./schemaCompare";

const column = (name: string, data_type = "integer"): ColumnInfo => ({ name, data_type, notnull: false, pk: false });
const table = (name: string, columns: ColumnInfo[]): TableInfo => ({ name, kind: "table", columns, foreign_keys: [] });

describe("compareSchemas", () => {
  it("finds nothing between identical schemas", () => {
    const schema = [table("orders", [column("id")])];
    expect(compareSchemas(schema, schema, "staging")).toEqual({ isIdentical: true, report: "" });
  });

  it("reports tables and columns found on one side only, and retyped columns", () => {
    const here = [
      table("orders", [column("id"), column("total", "numeric"), column("note", "text")]),
      table("audit", []),
    ];
    const there = [table("orders", [column("id"), column("total"), column("legacy")]), table("old_logs", [])];
    const { isIdentical, report } = compareSchemas(here, there, "staging");

    expect(isIdentical).toBe(false);
    expect(report.split("\n")).toEqual([
      "Schema compared with staging",
      "",
      "Tables only here: audit",
      "Tables only in staging: old_logs",
      "orders: columns only here: note; columns only in staging: legacy; total: integer there, numeric here",
    ]);
  });
});
