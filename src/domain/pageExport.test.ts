import { describe, expect, it } from "vitest";
import { exportPage, type ExportedPage } from "./pageExport";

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
});
