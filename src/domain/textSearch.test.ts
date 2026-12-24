import { describe, expect, it } from "vitest";
import { bestTitlesFirst, containsAllWords, excerptAround, searchWords } from "./textSearch";

describe("text search", () => {
  it("needs every word, in any order, case ignored", () => {
    const words = searchWords("  Orders   JOIN ");
    expect(words).toEqual(["orders", "join"]);
    expect(containsAllWords("SELECT * FROM customers JOIN orders", words)).toBe(true);
    expect(containsAllWords("SELECT * FROM orders", words)).toBe(false);
  });

  it("puts the exact title first, then titles holding the words, then the rest", () => {
    const blocks = ["Clean up", "Block 13", "Block 1"].map((label) => ({ label, section: "Blocks" }));
    const labels = bestTitlesFirst(blocks, searchWords("block 1")).map((entry) => entry.label);
    expect(labels).toEqual(["Block 1", "Block 13", "Clean up"]);
  });

  it("leads with the section of the best title, and keeps the order when nothing is typed", () => {
    const entries = [
      { label: "Export migrations", section: "Commands" },
      { label: "Archive", section: "Blocks" },
      { label: "Users", section: "Blocks" },
    ];
    const labels = bestTitlesFirst(entries, searchWords("users")).map((entry) => entry.label);
    expect(labels).toEqual(["Users", "Archive", "Export migrations"]);
    expect(bestTitlesFirst(entries, [])).toEqual(entries);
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
