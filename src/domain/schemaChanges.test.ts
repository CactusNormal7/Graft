import { describe, expect, it } from "vitest";
import type { TableInfo } from "../types";
import { describeSchemaChanges, diffSchemas, hasSchemaChanges, summarizeSchemaChanges } from "./schemaChanges";

function table(name: string, columns: [string, string, boolean?][], extra: Partial<TableInfo> = {}): TableInfo {
  return {
    name,
    kind: "table",
    columns: columns.map(([columnName, dataType, notnull = false]) => ({
      name: columnName,
      data_type: dataType,
      notnull,
      pk: false,
    })),
    foreign_keys: [],
    ...extra,
  };
}

const USERS = table("users", [
  ["id", "INTEGER"],
  ["name", "TEXT"],
]);

describe("diffSchemas", () => {
  it("finds nothing when the schema is the same", () => {
    expect(hasSchemaChanges(diffSchemas([USERS], [USERS]))).toBe(false);
  });

  it("lists created and dropped tables", () => {
    const orders = table("orders", [["id", "INTEGER"]]);
    const changes = diffSchemas([USERS], [orders]);
    expect(changes).toMatchObject({ addedTables: ["orders"], droppedTables: ["users"], alteredTables: [] });
    expect(summarizeSchemaChanges(changes)).toBe("+1 table, −1 table");
  });

  it("lists columns added, dropped and retyped, and indexes and triggers", () => {
    const after = table(
      "users",
      [
        ["id", "INTEGER"],
        ["name", "VARCHAR(80)", true],
        ["email", "TEXT"],
      ],
      {
        indexes: [{ name: "users_email", columns: ["email"], unique: true, primary: false }],
        triggers: [{ name: "users_audit", timing: "AFTER", events: ["UPDATE"], definition: "" }],
      },
    );
    const changes = diffSchemas([USERS], [after]);
    expect(changes.alteredTables).toEqual([
      {
        table: "users",
        addedColumns: ["email"],
        droppedColumns: [],
        changedColumns: ["name: TEXT → VARCHAR(80) NOT NULL"],
        addedIndexes: ["users_email"],
        droppedIndexes: [],
        addedTriggers: ["users_audit"],
        droppedTriggers: [],
      },
    ]);
    expect(summarizeSchemaChanges(changes)).toBe("1 altered");
    expect(describeSchemaChanges(changes)).toBe(
      "users: + column email; ~ name: TEXT → VARCHAR(80) NOT NULL; + index users_email; + trigger users_audit",
    );
  });
});
