import { describe, expect, it } from "vitest";
import { MAX_EXPORTED_RESULT_ROWS, exportPage, type ExportedPage } from "./pageExport";
import type { QueryResult } from "../types";

const page: ExportedPage = {
  projectName: "billing",
  pageName: "Migration v2.3",
  notes: ["Run the backfill first.\n\nThen drop */ the column."],
  blocks: [
    { title: "Add column", blockType: "migration", sql: "ALTER TABLE t ADD c INT;\n", tags: ["v2.3"] },
    { title: "Check", blockType: "query", sql: "SELECT `c` FROM t;" },
  ],
};

describe("page export", () => {
  it("writes a SQL script: notes as line comments, then each block under its heading", () => {
    expect(exportPage(page, "sql")).toBe(
      [
        "-- billing · Migration v2.3",
        "-- Exported from Graft. Blocks in execution order.",
        "",
        "-- Run the backfill first.\n--\n-- Then drop */ the column.",
        "",
        `-- ${"-".repeat(70)}\n-- Add column  [migration]  #v2.3\n-- ${"-".repeat(70)}\nALTER TABLE t ADD c INT;`,
        "",
        `-- ${"-".repeat(70)}\n-- Check  [query]\n-- ${"-".repeat(70)}\nSELECT \`c\` FROM t;`,
        "",
      ].join("\n"),
    );
  });

  it("writes Markdown with one section per block and SQL fences that backticks cannot close", () => {
    const markdown = exportPage(page, "markdown");
    expect(markdown.startsWith("# Migration v2.3\n\n_billing · exported from Graft")).toBe(true);
    expect(markdown).toContain("## Add column\n\n`migration` · #v2.3\n\n```sql\nALTER TABLE t ADD c INT;\n```");
    expect(markdown).toContain("```sql\nSELECT `c` FROM t;\n```");
    expect(
      exportPage({ ...page, blocks: [{ title: "x", blockType: "query", sql: "SELECT '```'" }] }, "markdown"),
    ).toContain("````sql\nSELECT '```'\n````");
  });

  it("shows each block's last result under its SQL in Markdown, not in the SQL script", () => {
    const result: QueryResult = { columns: ["c"], rows: [[1], [null]], rows_affected: 0, elapsed_ms: 1 };
    const withResult = { ...page, blocks: [{ ...page.blocks[1], result }] };
    expect(exportPage(withResult, "markdown")).toContain("```\n\n| c |\n| --- |\n| 1 |\n| NULL |");
    expect(exportPage(withResult, "sql")).not.toContain("| c |");
  });

  it("caps a long result and says how many rows were left out", () => {
    const rows = Array.from({ length: MAX_EXPORTED_RESULT_ROWS + 5 }, (_, index) => [index]);
    const result: QueryResult = { columns: ["n"], rows, rows_affected: 0, elapsed_ms: 1, total_rows: 900 };
    const markdown = exportPage({ ...page, blocks: [{ ...page.blocks[1], result }] }, "markdown");
    expect(markdown).toContain(`_${900 - MAX_EXPORTED_RESULT_ROWS} more row(s) not shown._`);
    expect(markdown).not.toContain(`| ${MAX_EXPORTED_RESULT_ROWS} |`);
  });

  it("writes the affected rows of a statement without columns", () => {
    const result: QueryResult = { columns: [], rows: [], rows_affected: 3, elapsed_ms: 1 };
    expect(exportPage({ ...page, blocks: [{ ...page.blocks[0], result }] }, "markdown")).toContain(
      "_3 row(s) affected._",
    );
  });
});
