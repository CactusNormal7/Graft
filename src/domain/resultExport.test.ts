import { describe, expect, it } from "vitest";
import type { QueryResult } from "../types";
import { formatResult } from "./resultExport";

const result: QueryResult = {
  columns: ["name", "note", "total"],
  rows: [
    ["Ada", 'said "hi", left', 12.5],
    ["Linus", null, 3],
    ["Grace", "two\nlines", true],
  ],
  rows_affected: 0,
  elapsed_ms: 1,
};

describe("result export", () => {
  it("writes CSV with a header, quoting only the fields that need it", () => {
    expect(formatResult(result, "csv")).toBe(
      'name,note,total\r\nAda,"said ""hi"", left",12.5\r\nLinus,,3\r\nGrace,"two\nlines",true\r\n',
    );
  });

  it("writes JSON as an array of row objects, NULL kept as null", () => {
    expect(JSON.parse(formatResult(result, "json"))[1]).toEqual({ name: "Linus", note: null, total: 3 });
  });
});

describe("Markdown result tables", () => {
  it("writes a table, escapes pipes and line breaks, and shows NULL", () => {
    const result = {
      columns: ["name", "note"],
      rows: [
        ["a|b", null],
        ["c", "two\nlines"],
      ],
      rows_affected: 0,
      elapsed_ms: 1,
    };
    expect(formatResult(result, "markdown")).toBe(
      "| name | note |\n| --- | --- |\n| a\\|b | NULL |\n| c | two lines |\n",
    );
  });
});
