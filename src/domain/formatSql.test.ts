import { describe, expect, it } from "vitest";
import { formatSqlText } from "./formatSql";

describe("formatSqlText", () => {
  it("puts each clause on its own line with uppercase keywords", () => {
    expect(formatSqlText("select id, name from users where id = 1", "postgres")).toBe(
      "SELECT\n  id,\n  name\nFROM\n  users\nWHERE\n  id = 1\n",
    );
  });

  it("keeps favorite references and dialect quoting as written", () => {
    const formatted = formatSqlText("select `total` from {{recent orders}} limit 5", "mysql");
    expect(formatted).toContain("`total`");
    expect(formatted).toContain("{{recent orders}}");
  });

  it("throws on SQL it cannot read instead of guessing", () => {
    expect(() => formatSqlText("select 'unterminated", "sqlite")).toThrow();
  });
});
