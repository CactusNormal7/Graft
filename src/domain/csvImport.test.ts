import { describe, expect, it } from "vitest";
import type { TableInfo } from "../types";
import { MAX_IMPORTED_ROWS, csvToInserts, detectDelimiter, parseCsv } from "./csvImport";

const customers: TableInfo = {
  name: "customers",
  kind: "table",
  columns: [
    { name: "id", data_type: "integer", notnull: true, pk: true },
    { name: "name", data_type: "text", notnull: true, pk: false },
    { name: "country", data_type: "text", notnull: false, pk: false },
  ],
  foreign_keys: [],
};

describe("parseCsv", () => {
  it("reads quoted fields holding delimiters, quotes and line breaks", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"\nthere'],
    ]);
  });

  it("tells an empty field (NULL) from an empty quoted one", () => {
    expect(parseCsv('a,b,c\n,"",z')).toEqual([
      ["a", "b", "c"],
      [null, "", "z"],
    ]);
  });

  it("skips blank lines and a byte order mark", () => {
    expect(parseCsv("\uFEFFa\n\n1\n")).toEqual([["a"], ["1"]]);
  });

  it("detects semicolons and tabs", () => {
    expect(detectDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(detectDelimiter("a\tb\n1\t2")).toBe("\t");
    expect(detectDelimiter('"x,y";z')).toBe(";");
  });
});

describe("csvToInserts", () => {
  it("fills the table named like the file, keeping its known columns", () => {
    const { sql, warnings } = csvToInserts(
      "id,name,extra\n1,Ada,x\n2,O'Neil,y",
      "Customers.csv",
      [customers],
      "postgres",
    );
    expect(sql).toBe(`INSERT INTO "customers" ("id", "name") VALUES\n  ('1', 'Ada'),\n  ('2', 'O''Neil');\n`);
    expect(warnings).toContain('Ignored columns not in "customers": extra.');
  });

  it("falls back to the table whose columns fit the header", () => {
    const { sql } = csvToInserts("name,country\nAda,UK", "export-2026.csv", [customers], "sqlite");
    expect(sql).toContain('INSERT INTO "customers" ("name", "country")');
  });

  it("names the table after the file when nothing matches", () => {
    const { sql, warnings } = csvToInserts("sku,price\nA1,3", "products.csv", [customers], "mysql");
    expect(sql).toContain("INSERT INTO `products` (`sku`, `price`)");
    expect(warnings[0]).toContain("No table matches");
  });

  it("skips rows with the wrong number of fields and writes NULL for empty fields", () => {
    const { sql, warnings } = csvToInserts("id,name\n1,\n2,Bob,extra", "customers.csv", [customers], "postgres");
    expect(sql).toContain("('1', NULL)");
    expect(sql).not.toContain("Bob");
    expect(warnings).toContain("Skipped 1 row(s) without 2 fields.");
  });

  it("splits large files into INSERTs of 100 rows and caps the row count", () => {
    const rows = Array.from({ length: MAX_IMPORTED_ROWS + 5 }, (_, index) => `${index},n`);
    const { sql, warnings } = csvToInserts(["id,name", ...rows].join("\n"), "customers.csv", [customers], "sqlite");
    expect(sql.match(/INSERT INTO/g)).toHaveLength(MAX_IMPORTED_ROWS / 100);
    expect(warnings.some((warning) => warning.startsWith("Only the first"))).toBe(true);
  });

  it("asks for a header and rows", () => {
    expect(csvToInserts("id,name\n", "customers.csv", [customers], "sqlite").sql).toBe("");
  });
});
