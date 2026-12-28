/**
 * Scripts that are one transaction from end to end (`BEGIN; …; COMMIT;`).
 * Their author wants all of it or nothing: the backend rolls such a script
 * back when a statement fails, instead of leaving the transaction open with
 * the statements that had passed.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { splitStatements } from "./sqlStatements";

const OPENS_TRANSACTION =
  /^(?:begin(?:\s+(?:transaction|work|deferred|immediate|exclusive|isolation|read)\b[\s\S]*)?|start\s+transaction\b[\s\S]*)$/i;
const COMMITS_TRANSACTION = /^(?:commit|end)(?:\s+(?:transaction|work))?$/i;
/** `ROLLBACK TO savepoint` stays inside the transaction. */
const ENDS_TRANSACTION = /^(?:commit\b|rollback(?!\s+(?:\w+\s+)?to\b))/i;

export function isTransactionScript(sql: string): boolean {
  const statements = splitStatements(sql);
  const between = statements.slice(1, -1);
  return (
    statements.length >= 2 &&
    OPENS_TRANSACTION.test(statements[0]) &&
    COMMITS_TRANSACTION.test(statements[statements.length - 1]) &&
    !between.some((statement) => OPENS_TRANSACTION.test(statement) || ENDS_TRANSACTION.test(statement))
  );
}
