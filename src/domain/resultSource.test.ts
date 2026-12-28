import { describe, expect, it } from "vitest";
import { col, table, usersReviews } from "../test/schema";
import type { DbEngine } from "./connections";
import { findSourceTable, type SourcedResult } from "./resultSource";

const schema = [
  ...usersReviews,
  table("recent_users", [col("id")], [], "view"),
  table("Orders", [col("id", "INTEGER", true)]),
  { ...table("billing.users", [col("id", "INTEGER", true)]), schema: "billing" },
];

/** The table's name, or why the rows can't be traced to one. */
function sourceOf(sql: string, dialect: DbEngine = "sqlite", resultSets: Partial<SourcedResult> = {}): string {
  const source = findSourceTable({ source: { sql }, ...resultSets }, schema, dialect);
  return source.ok ? source.table.name : source.reason;
}

describe("findSourceTable", () => {
  it.each([
    "SELECT * FROM users",
    "select id, name from users u where u.name = 'a, b' order by name limit 5;",
    "SELECT u.* FROM users AS u",
    "SELECT u.id, name AS name FROM users u",
    'SELECT "id" FROM "users"',
    "SELECT DISTINCT id, name FROM users",
    "SELECT * FROM users WHERE id IN (SELECT user_id FROM reviews GROUP BY user_id)",
    "-- JOIN reviews\nSELECT * FROM users",
  ])("traces a plain read to its table: %s", (sql) => {
    expect(sourceOf(sql)).toBe("users");
  });

  it.each([
    ["SELECT r.rid AS id, u.name FROM reviews r JOIN users u ON u.id = r.user_id", /joins/],
    // Looks exactly like rows of `users`.
    ["SELECT u.id, u.name FROM users u, reviews", /joins/],
    ["SELECT id, name FROM users UNION SELECT rid, body FROM reviews", /combines/],
    ["SELECT id FROM users GROUP BY id", /groups/],
    ["SELECT id FROM (SELECT id FROM users)", /subquery/],
    ["SELECT id FROM generate_users()", /function/],
    ["SELECT id, upper(name) FROM users", /"upper\(name\)" is computed/],
    ["SELECT id, body AS name FROM users", /renamed/],
    ["SELECT id FROM recent_users", /is a view/],
    ["SELECT id FROM nowhere", /doesn't know the table "nowhere"/],
    ["SELECT 1 AS id", /reads no table/],
    ["WITH u AS (SELECT * FROM users) SELECT * FROM u", /plain SELECT/],
    ["PRAGMA table_info(users)", /plain SELECT/],
  ])("says why it refuses: %s", (sql, reason) => {
    expect(sourceOf(sql)).toMatch(reason);
  });

  it("follows each engine's letter case", () => {
    expect(sourceOf("SELECT * FROM ORDERS", "sqlite")).toBe("Orders");
    expect(sourceOf("SELECT * FROM USERS", "postgres")).toBe("users");
    expect(sourceOf("SELECT * FROM Orders", "postgres")).toMatch(/doesn't know/);
    expect(sourceOf('SELECT * FROM "Orders"', "postgres")).toBe("Orders");
  });

  it("tells a table from its namesake in another schema", () => {
    expect(sourceOf("SELECT * FROM billing.users", "postgres")).toBe("billing.users");
    expect(sourceOf("SELECT * FROM users", "postgres")).toBe("users");
  });

  it("finds the statement behind each result set of a script", () => {
    const script = "SELECT * FROM users; UPDATE users SET name = ''; SELECT * FROM reviews;";
    const statement_results = [{}, {}] as SourcedResult["statement_results"];
    expect(sourceOf(script, "sqlite", { statement_results, shown_statement_result: 0 })).toBe("users");
    expect(sourceOf(script, "sqlite", { statement_results, shown_statement_result: 1 })).toBe("reviews");
  });

  it("doesn't guess when a statement left no result set", () => {
    expect(sourceOf("SELECT * FROM users; SELECT * FROM reviews;")).toMatch(/Can't tell which statement/);
    expect(findSourceTable({}, schema, "sqlite")).toMatchObject({ ok: false });
  });
});
