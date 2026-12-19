import { describe, expect, it } from "vitest";
import type { RoutineInfo, TableInfo } from "../types";
import { toLanguageServerSchema } from "./languageServerSchema";

describe("toLanguageServerSchema", () => {
  it("splits schema-qualified names and describes columns by their type", () => {
    const tables: TableInfo[] = [
      {
        name: "app.orders",
        kind: "table",
        columns: [{ name: "total", data_type: "numeric", notnull: true, pk: false }],
        foreign_keys: [],
      },
      { name: "customers", kind: "view", columns: [], foreign_keys: [] },
    ];
    const routines: RoutineInfo[] = [
      { name: "app.refresh_totals", kind: "function", arguments: "since date", definition: "" },
    ];
    expect(toLanguageServerSchema(tables, routines)).toEqual({
      tables: [
        {
          catalog: null,
          database: "app",
          tableName: "orders",
          columns: [{ columnName: "total", description: "numeric" }],
        },
        { catalog: null, database: null, tableName: "customers", columns: [] },
      ],
      functions: [{ name: "refresh_totals", description: "function app.refresh_totals(since date)" }],
    });
  });
});
