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
