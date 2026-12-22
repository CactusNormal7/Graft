import { describe, expect, it } from "vitest";
import { countMatches, replaceMatches, type TextQuery } from "./textReplace";

const query = (text: string, options: Partial<TextQuery> = {}): TextQuery => ({
  text,
  isCaseSensitive: false,
  isWholeWord: false,
  ...options,
});

describe("replace across blocks", () => {
  const sql = "SELECT user_id FROM users JOIN Users_archive ON users.id = user_id";

  it("matches anywhere, ignoring case, by default", () => {
    expect(countMatches(sql, query("users"))).toBe(3);
  });

  it("matches whole words only when asked", () => {
    expect(countMatches(sql, query("users", { isWholeWord: true }))).toBe(2);
    expect(replaceMatches(sql, query("users", { isWholeWord: true }), "accounts")).toBe(
      "SELECT user_id FROM accounts JOIN Users_archive ON accounts.id = user_id",
    );
  });

  it("respects case when asked", () => {
    expect(countMatches(sql, query("Users", { isCaseSensitive: true }))).toBe(1);
  });

  it("takes the text and the replacement literally", () => {
    expect(replaceMatches("price * 2 + price", query("price * 2"), "$1 cost")).toBe("$1 cost + price");
  });

  it("finds nothing for an empty query", () => {
    expect(countMatches(sql, query(""))).toBe(0);
    expect(replaceMatches(sql, query(""), "x")).toBe(sql);
  });
});
