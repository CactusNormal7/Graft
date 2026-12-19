/**
 * Replaces the server's diagnostics. Its parser rejects valid PostgreSQL and
 * MySQL syntax (window functions, OFFSET, ON CONFLICT, EXPLAIN, BEGIN…), so
 * its errors would underline correct SQL. Graft keeps its own checks (unknown
 * tables and columns, the error of the last run) and uses the server for
 * completion only.
 */
export default function createDiagnostics(uri: string) {
  return { uri, diagnostics: [] };
}
