/**
 * Calls to the database backend (`src-tauri/src/db` and
 * `src-tauri/src/credentials.rs`). Passwords go to the OS keychain and are
 * never read back by the webview: the backend looks them up when it connects.
 */
import { invoke } from "@tauri-apps/api/core";
import type { DbConnection } from "./domain/connections";
import type { DbSchema, QueryResult } from "./types";

export const executeSql = (connection: DbConnection, sql: string, maxRows: number) =>
  invoke<QueryResult>("execute_sql", { connection, sql, maxRows });

/** Close the session shared by the blocks: temporary tables, settings and
 *  an open transaction (rolled back) are discarded. */
export const resetSession = () => invoke<void>("reset_session");

export const introspectSchema = (connection: DbConnection) =>
  invoke<DbSchema>("introspect_schema", { connection });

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
