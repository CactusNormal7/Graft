import { describe, expect, it } from "vitest";
import { analyzeSqlObjects, normalizeObjectName } from "./sqlObjects";

describe("normalizeObjectName", () => {
  it("drops quotes, schema prefix and case", () => {
    expect(normalizeObjectName('"Main"."Users"')).toBe("users");
    expect(normalizeObjectName("`orders`")).toBe("orders");
    expect(normalizeObjectName("[dbo].[Items]")).toBe("items");
  });
});

describe("analyzeSqlObjects", () => {
  it("finds created tables and views", () => {
    const sql = `
      CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY);
      CREATE OR REPLACE VIEW active_users AS SELECT * FROM users WHERE active;`;
    const objects = analyzeSqlObjects(sql);
    expect(objects.creates).toEqual(["users", "active_users"]);
    expect(objects.uses).toEqual([]);
  });

  it("finds read and written tables", () => {
    const sql = `
      INSERT INTO audit_log (user_id)
      SELECT u.id FROM users u JOIN orders o ON o.user_id = u.id;
      UPDATE products SET stock = 0;
      DELETE FROM sessions;`;
    expect(analyzeSqlObjects(sql).uses.sort()).toEqual(
      ["audit_log", "orders", "products", "sessions", "users"],
    );
  });

  it("reads every table of a comma-separated FROM list", () => {
    expect(analyzeSqlObjects("SELECT * FROM a x, b AS y, c").uses.sort()).toEqual(["a", "b", "c"]);
  });

  it("links indexes and triggers to their table", () => {
    const sql = "CREATE INDEX idx_orders_user ON orders (user_id);";
    expect(analyzeSqlObjects(sql)).toMatchObject({ creates: ["idx_orders_user"], uses: ["orders"] });
  });

  it("follows foreign keys", () => {
    const sql = "CREATE TABLE orders (id INT, user_id INT REFERENCES users(id));";
    expect(analyzeSqlObjects(sql).uses).toEqual(["users"]);
  });

  it("ignores names inside comments and strings", () => {
    const sql = "-- FROM ghosts\nSELECT 'FROM phantoms' /* JOIN spirits */ FROM real_table";
    expect(analyzeSqlObjects(sql).uses).toEqual(["real_table"]);
  });

  it("finds routine calls, but not the routine it creates", () => {
    const sql = "CREATE FUNCTION audit() RETURNS trigger AS $$ BEGIN PERFORM log_change(); END $$; CALL nightly.refresh();";
    const { calls } = analyzeSqlObjects(sql);
    expect(calls).toContain("log_change");
    expect(calls).toContain("refresh");
    expect(calls).not.toContain("audit");
  });

  it("ignores subqueries and table functions", () => {
    expect(analyzeSqlObjects("SELECT * FROM (SELECT 1) t, json_each('[1]')").uses).toEqual([]);
  });
});
