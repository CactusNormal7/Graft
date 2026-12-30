/**
 * Calls to the database backend (`src-tauri/src/db` and
 * `src-tauri/src/credentials.rs`). Passwords go to the OS keychain and are
 * never read back by the webview: the backend looks them up when it connects.
 */
import { invoke } from "@tauri-apps/api/core";
import type { DbConnection } from "./domain/connections";
import type { DatabaseAccess, DatabaseIntrospection, QueryResult, RoleInfo } from "./types";
import { withStatementResults, type BackendQueryResult } from "./domain/resultSets";
import type { ParameterizedStatement } from "./domain/queryParameters";

/** Rejects with a `SqlError` (see `readSqlError`). `isTransaction` marks a
 *  script that is all or nothing (see domain/transactionScript): the backend
 *  rolls it back when it fails, and refuses it inside an open transaction. */
export const executeSql = async (
  connection: DbConnection,
  sql: string,
  maxRows: number,
  isTransaction = false,
): Promise<QueryResult> =>
  withStatementResults(
    await invoke<BackendQueryResult>("execute_sql", { connection, sql, maxRows, isTransaction }),
  );

/** One statement with `:name` parameters; the backend binds the values. Rejects like `executeSql`. */
export const executeParameterizedSql = async (
  connection: DbConnection,
  statement: ParameterizedStatement,
  maxRows: number,
): Promise<QueryResult> =>
  withStatementResults(
    await invoke<BackendQueryResult>("execute_parameterized_sql", { connection, statement, maxRows }),
  );

/** Apply the changes of a review block, one statement at a time: the backend
 *  commits only if each changed exactly one row. Rejects like `executeSql`,
 *  positions counted over the statements put end to end. */
export const applyRowChanges = (connection: DbConnection, statements: string[]) =>
  invoke<QueryResult>("apply_row_changes", { connection, statements });

/** A failed run: the engine's message and, on PostgreSQL, the 0-based
 *  character position of the problem in the submitted SQL. */
export interface SqlError {
  message: string;
  position: number | null;
}

/** Normalize what `executeSql` rejected with. */
export function readSqlError(error: unknown): SqlError {
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message, position } = error as { message: unknown; position?: unknown };
    return { message: String(message), position: typeof position === "number" ? position : null };
  }
  return { message: String(error), position: null };
}

/** Interrupt the statement running now. Resolves to false when
 *  the engine cannot (SQLite) or nothing runs. */
export const cancelQuery = () => invoke<boolean>("cancel_query");

/** Close the session the blocks share on a database, or every session
 *  without one: temporary tables, settings and an open transaction (rolled
 *  back) are discarded. */
export const resetSession = (connection?: DbConnection) =>
  invoke<void>("reset_session", { connection: connection ?? null });

/** Whether the session on a database is inside a transaction; null when the
 *  session could not answer. */
export const transactionState = (connection: DbConnection) =>
  invoke<boolean | null>("transaction_state", { connection });

export const introspectSchema = (connection: DbConnection) =>
  invoke<DatabaseIntrospection>("introspect_schema", { connection });

/** Who may do what on the tables; null on SQLite, which has no users. */
export const readAccess = (connection: DbConnection) => invoke<DatabaseAccess | null>("read_access", { connection });

/** Set an account's password without going through a block: nothing keeps it.
 *  A locked MySQL account is unlocked. */
export const setRolePassword = (connection: DbConnection, role: RoleInfo, newPassword: string) =>
  invoke<void>("set_role_password", {
    connection,
    target: { name: role.name, host: role.host ?? null, isUnlocked: !role.can_login },
    newPassword,
  });

/** Resolves to the server version (e.g. "PostgreSQL 16.4"); rejects with the
 *  connection error. `password` is the one typed in a form, if any. */
export const testConnection = (connection: DbConnection, password: string | null) =>
  invoke<string>("test_connection", { connection, password });

export const savePassword = (credentialId: string, password: string) =>
  invoke<void>("save_password", { credentialId, password });

export const deletePassword = (credentialId: string) =>
  invoke<void>("delete_password", { credentialId });

export const hasPassword = (credentialId: string) =>
  invoke<boolean>("has_password", { credentialId });

/** A keychain entry name that no other project will reuse. */
export function newCredentialId(): string {
  return `graft-${crypto.randomUUID()}`;
}
