/**
 * A script whose statements return rows (`SELECT …; SELECT …;`) yields one
 * result set per statement. The backend sends the last one as the result and
 * the earlier ones beside it; the block shows the last first and lets the
 * user switch between them. Whatever acts on "the result" (exports, baseline,
 * generated INSERTs) then acts on the result set shown.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { QueryResult, ResultSet } from "../types";

/** What `execute_sql` answers: the earlier result sets sent apart. */
export type BackendQueryResult = QueryResult & { earlier_result_sets?: ResultSet[] };

/** The result as the canvas keeps it: every result set listed, the last shown. */
export function withStatementResults(answer: BackendQueryResult): QueryResult {
  const { earlier_result_sets: earlierResultSets = [], ...result } = answer;
  if (earlierResultSets.length === 0) return result;
  const lastResultSet: ResultSet = {
    columns: result.columns,
    rows: result.rows,
    total_rows: result.total_rows ?? result.rows.length,
    truncated: result.truncated ?? false,
    opaque_cells: result.opaque_cells,
  };
  const statementResults = [...earlierResultSets, lastResultSet];
  return { ...result, statement_results: statementResults, shown_statement_result: statementResults.length - 1 };
}

export function statementResultCount(result: QueryResult | null): number {
  return result?.statement_results?.length ?? 1;
}

/** The same run, showing another of its result sets. */
export function showStatementResult(result: QueryResult, index: number): QueryResult {
  const resultSet = result.statement_results?.[index];
  if (!resultSet) return result;
  // Left out when a result set has none: the previous one's must not stay.
  return { ...result, opaque_cells: undefined, ...resultSet, shown_statement_result: index };
}
