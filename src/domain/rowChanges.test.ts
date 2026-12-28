import { describe, expect, it } from "vitest";
import { cutAfterStatements, hasEveryStatement, holdsRowChanges, isAsWritten, rowChangesWrittenAs } from "./rowChanges";
import { NO_CHANGES_SQL } from "./rowEditsSql";

const SCRIPT = `-- people: 1 cell; really
BEGIN;
UPDATE people SET name = 'a;b' WHERE id = 1;
COMMIT;
`;
const rowChanges = rowChangesWrittenAs(SCRIPT);

describe("rowChanges", () => {
  it("cuts a script into statements that put together are the script", () => {
    const pieces = cutAfterStatements(SCRIPT);
    expect(pieces).toHaveLength(3);
    expect(pieces[1]).toBe("\nUPDATE people SET name = 'a;b' WHERE id = 1;");
    expect(pieces.join("")).toBe(SCRIPT);
  });

  it("tells the SQL Graft wrote from the SQL edited since", () => {
    expect(isAsWritten({ sql: SCRIPT, rowChanges })).toBe(true);
    expect(isAsWritten({ sql: SCRIPT.replace("id = 1", "id > 0"), rowChanges })).toBe(false);
    expect(isAsWritten({ sql: SCRIPT })).toBe(false);
  });

  it("holds changes as long as its SQL writes something", () => {
    expect(holdsRowChanges({ sql: SCRIPT, rowChanges })).toBe(true);
    expect(holdsRowChanges({ sql: SCRIPT })).toBe(false);
    expect(holdsRowChanges({ sql: NO_CHANGES_SQL, rowChanges })).toBe(false);
    expect(holdsRowChanges({ sql: "SELECT 1", rowChanges })).toBe(false);
  });

  it("takes a selection of every statement for the whole script", () => {
    expect(hasEveryStatement(SCRIPT.slice(SCRIPT.indexOf("BEGIN")).trim(), SCRIPT)).toBe(true);
    expect(hasEveryStatement("UPDATE people SET name = 'a;b' WHERE id = 1;", SCRIPT)).toBe(false);
  });
});
