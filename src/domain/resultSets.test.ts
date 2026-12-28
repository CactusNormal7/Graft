import { describe, expect, it } from "vitest";
import { showStatementResult, statementResultCount, withStatementResults } from "./resultSets";

const SINGLE = { columns: ["id"], rows: [[1]], rows_affected: 0, elapsed_ms: 2, total_rows: 1, truncated: false };

describe("statement results", () => {
  it("leaves a single result as it is", () => {
    const result = withStatementResults(SINGLE);
    expect(result).toEqual(SINGLE);
    expect(statementResultCount(result)).toBe(1);
  });

  it("lists every result set, shows the last, and switches between them", () => {
    const earlier = { columns: ["total"], rows: [[3]], total_rows: 1, truncated: false };
    const result = withStatementResults({ ...SINGLE, earlier_result_sets: [earlier] });
    expect(result).not.toHaveProperty("earlier_result_sets");
    expect(statementResultCount(result)).toBe(2);
    expect(result.shown_statement_result).toBe(1);

    const first = showStatementResult(result, 0);
    expect(first).toMatchObject({ columns: ["total"], rows: [[3]], shown_statement_result: 0, elapsed_ms: 2 });
    expect(showStatementResult(first, 1)).toMatchObject({ columns: ["id"], rows: [[1]], shown_statement_result: 1 });
  });

  it("keeps each result set's labels with it", () => {
    const earlier = { columns: ["total"], rows: [[3]], total_rows: 1, truncated: false };
    const result = withStatementResults({ ...SINGLE, opaque_cells: [[0, 0]], earlier_result_sets: [earlier] });
    const first = showStatementResult(result, 0);
    expect(first.opaque_cells).toBeUndefined();
    expect(showStatementResult(first, 1).opaque_cells).toEqual([[0, 0]]);
  });
});
