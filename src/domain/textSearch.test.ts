import { describe, expect, it } from "vitest";
import { containsAllWords, excerptAround, searchWords } from "./textSearch";

describe("text search", () => {
  it("needs every word, in any order, case ignored", () => {
    const words = searchWords("  Orders   JOIN ");
    expect(words).toEqual(["orders", "join"]);
    expect(containsAllWords("SELECT * FROM customers JOIN orders", words)).toBe(true);
    expect(containsAllWords("SELECT * FROM orders", words)).toBe(false);
  });

  it("shows the part of a long script where the match is", () => {
    const sql = `-- ${"setup ".repeat(30)}\nUPDATE invoices SET paid = true;`;
    const excerpt = excerptAround(sql, ["invoices"], 40)!;
    expect(excerpt).toContain("invoices");
    expect(excerpt.startsWith("…")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(42);
  });

  it("has no excerpt without a match", () => {
    expect(excerptAround("SELECT 1", ["orders"], 40)).toBeNull();
  });
});
