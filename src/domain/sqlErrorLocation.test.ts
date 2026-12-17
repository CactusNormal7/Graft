import { describe, expect, it } from "vitest";
import { lineNumberAt, locateSqlError } from "./sqlErrorLocation";

function underlined(sql: string, message: string, position: number | null = null): string | null {
  const range = locateSqlError(sql, message, position);
  return range ? sql.slice(range.from, range.to) : null;
}

describe("SQL error location", () => {
  it("uses the position PostgreSQL reports, and underlines the token there", () => {
    const sql = "SELECT 1;\nSELECT * FORM users";
    expect(underlined(sql, "syntax error at or near \"FORM\"", sql.indexOf("FORM"))).toBe("FORM");
  });

  it("counts PostgreSQL positions in characters, not UTF-16 units", () => {
    const sql = "SELECT '😀' FORM t";
    const characterOffset = Array.from(sql).indexOf("F");
    expect(underlined(sql, "syntax error", characterOffset)).toBe("FORM");
  });

  it("finds the text MySQL quotes after near", () => {
    const sql = "SELECT 1;\nSELECT * FORM t WHERE x = 1";
    const message =
      "error returned from database: 1064 (42000): You have an error in your SQL syntax; check the manual " +
      "that corresponds to your MariaDB server version for the right syntax to use near 'FORM t WHERE x = 1' at line 1";
    expect(underlined(sql, message)).toBe("FORM");
  });

  it("points at the end when MySQL says the statement stopped early", () => {
    const sql = "SELECT * FROM (\n";
    expect(underlined(sql, "... to use near '' at line 1")).toBe("(");
  });

  it("finds the token SQLite names", () => {
    expect(underlined("select * form t", 'error returned from database: (code: 1) near "FORM": syntax error')).toBe(
      "form",
    );
  });

  it("finds a missing table or column by name, as a whole word", () => {
    expect(underlined("SELECT ids FROM t WHERE id = 1", "no such column: id")).toBe("id");
    expect(underlined("SELECT * FROM orders_old", "Table 'shop.orders_old' doesn't exist")).toBe("orders_old");
  });

  it("gives up on messages that do not say where", () => {
    expect(locateSqlError("SELECT 1", "connection refused", null)).toBeNull();
  });

  it("numbers lines from 1", () => {
    expect(lineNumberAt("a\nb\nc", 4)).toBe(3);
  });
});
