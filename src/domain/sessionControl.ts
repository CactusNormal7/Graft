/**
 * Stopping a database session seen in a result (running queries, blocked
 * sessions, open transactions): the columns that hold a session id, and the
 * statement that stops one. The statement opens in a block to review; nothing
 * here runs it.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbEngine } from "./connections";

export interface SessionIdColumn {
  name: string;
  index: number;
}

/** PostgreSQL backend ids: `pid`, `blocking_pid`, `blocked_pid`… */
const POSTGRES_SESSION_COLUMN = /^(?:pid|\w+_pid)$/i;
/** MySQL thread ids: `session_id`, `waiting_pid`, `blocking_pid`… */
const MYSQL_SESSION_COLUMN = /^(?:session_id|\w+_pid|processlist_id|thread_id)$/i;
/** The processlist names its thread id plain `id`: trusted only beside its other columns. */
const MYSQL_PROCESSLIST_COLUMNS = ["id", "command", "host"];
const SESSION_ID = /^\d+$/;

function isMysqlProcesslist(columns: string[]): boolean {
  const lowerCaseColumns = columns.map((column) => column.toLowerCase());
  return MYSQL_PROCESSLIST_COLUMNS.every((column) => lowerCaseColumns.includes(column));
}

export function sessionIdColumns(columns: string[], dialect: DbEngine): SessionIdColumn[] {
  const isSessionColumn = (name: string): boolean => {
    if (dialect === "postgres") return POSTGRES_SESSION_COLUMN.test(name);
    if (dialect !== "mysql") return false;
    return MYSQL_SESSION_COLUMN.test(name) || (name.toLowerCase() === "id" && isMysqlProcesslist(columns));
  };
  return columns.flatMap((name, index) => (isSessionColumn(name) ? [{ name, index }] : []));
}

/** The id as written in SQL, or null for anything but a whole number (NULL,
 *  text): only digits ever reach the generated statement. */
export function sessionIdOf(value: unknown): string | null {
  const text = typeof value === "number" || typeof value === "string" ? String(value) : "";
  return SESSION_ID.test(text) ? text : null;
}

/** Stops the session's running statement; ending the whole session is left
 *  commented out, since it also rolls back its transaction. */
export function stopSessionSql(sessionId: string, dialect: DbEngine): string {
  if (dialect === "mysql") {
    return `-- Stops the running statement; the session stays.\nKILL QUERY ${sessionId};\n-- Ends the whole session (rolls back its open transaction):\n-- KILL ${sessionId};\n`;
  }
  return `-- Cancels the running query; the session stays.\nSELECT pg_cancel_backend(${sessionId});\n-- Ends the whole session (rolls back its open transaction):\n-- SELECT pg_terminate_backend(${sessionId});\n`;
}
