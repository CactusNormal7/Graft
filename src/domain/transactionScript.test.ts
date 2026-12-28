import { describe, expect, it } from "vitest";
import { isTransactionScript } from "./transactionScript";

describe("isTransactionScript", () => {
  it.each([
    "BEGIN; DELETE FROM a; COMMIT;",
    "-- review\nbegin transaction;\nDELETE FROM a;\nend;",
    "START TRANSACTION; DELETE FROM a; COMMIT WORK",
    "BEGIN; SAVEPOINT s; DELETE FROM a; ROLLBACK TO SAVEPOINT s; COMMIT;",
    "BEGIN; INSERT INTO a VALUES ('COMMIT;'); COMMIT;",
  ])("is one transaction from end to end: %s", (sql) => expect(isTransactionScript(sql)).toBe(true));

  it.each([
    "DELETE FROM a;",
    "BEGIN; DELETE FROM a;",
    "BEGIN; DELETE FROM a; ROLLBACK;",
    "DELETE FROM b; BEGIN; DELETE FROM a; COMMIT;",
    "BEGIN; DELETE FROM a; COMMIT; DELETE FROM b;",
    "BEGIN; DELETE FROM a; COMMIT; BEGIN; DELETE FROM b; COMMIT;",
    "",
  ])("leaves the transactions of other scripts to their author: %s", (sql) => {
    expect(isTransactionScript(sql)).toBe(false);
  });
});
