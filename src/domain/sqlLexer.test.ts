import { describe, expect, it } from "vitest";
import { tokenizeSql } from "./sqlLexer";

const valuesOf = (sql: string) => tokenizeSql(sql).map((token) => token.value);

describe("tokenizeSql", () => {
  it("drops comments, nested ones included", () => {
    expect(valuesOf("SELECT 1 -- FROM a\n/* outer /* inner */ still comment */ FROM b")).toEqual([
      "select",
      "1",
      "from",
      "b",
    ]);
  });

  it("keeps a string whole, with its escapes", () => {
    const [literal, escaped] = tokenizeSql("'it''s; -- not a comment' E'a\\'b'");
    expect(literal).toMatchObject({ kind: "string", value: "it's; -- not a comment" });
    expect(escaped).toMatchObject({ kind: "string", value: "a'b" });
  });

  it("unquotes identifiers of every engine", () => {
    const tokens = tokenizeSql('"Order ""Lines""" `user-data` [Item Name]');
    expect(tokens.map((token) => [token.kind, token.value])).toEqual([
      ["quotedIdentifier", 'Order "Lines"'],
      ["quotedIdentifier", "user-data"],
      ["quotedIdentifier", "Item Name"],
    ]);
  });

  it("reads a dollar-quoted body as code", () => {
    expect(valuesOf("AS $body$ SELECT 1 FROM t $body$ LANGUAGE sql")).toEqual([
      "as",
      "select",
      "1",
      "from",
      "t",
      "language",
      "sql",
    ]);
  });

  it("tells parameters from casts", () => {
    const tokens = tokenizeSql("WHERE id = $1 AND name = :name AND d::date > ?");
    expect(tokens.filter((token) => token.kind === "parameter").map((token) => token.value)).toEqual([
      "$1",
      ":name",
      "?",
    ]);
  });

  it("keeps the offsets of each token", () => {
    expect(tokenizeSql("  users")[0]).toMatchObject({ from: 2, to: 7 });
  });

  it("runs an unterminated quote or comment to the end", () => {
    expect(tokenizeSql("SELECT 'open")).toHaveLength(2);
    expect(tokenizeSql("SELECT /* open")).toHaveLength(1);
  });
});
