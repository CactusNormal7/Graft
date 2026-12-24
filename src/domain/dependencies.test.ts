import { describe, expect, it } from "vitest";
import { deriveDependencyLinks } from "./dependencies";

describe("deriveDependencyLinks", () => {
  it("links the block creating a table to the blocks using it", () => {
    const links = deriveDependencyLinks([
      { id: "migration", sql: "CREATE TABLE users (id INT); CREATE TABLE orders (id INT);" },
      { id: "seed", sql: "INSERT INTO users VALUES (1);" },
      { id: "report", sql: "SELECT * FROM orders JOIN users USING (id);" },
    ]);
    expect(links).toEqual([
      { source: "migration", target: "seed", objects: ["users"] },
      { source: "migration", target: "report", objects: ["orders", "users"] },
    ]);
  });

  it("links a table drawn on the canvas to the blocks using that table", () => {
    const links = deriveDependencyLinks(
      [
        { id: "report", sql: "SELECT * FROM sales.orders" },
        { id: "other", sql: "SELECT 1" },
      ],
      [{ id: "orders-table", table: "sales.orders" }],
    );
    expect(links).toEqual([{ source: "orders-table", target: "report", objects: ["orders"] }]);
  });

  it("links the block creating a routine to the blocks calling it", () => {
    const links = deriveDependencyLinks([
      {
        id: "function",
        sql: "CREATE FUNCTION public.add_tax(amount numeric) RETURNS numeric AS $$ SELECT amount * 1.2 $$ LANGUAGE sql;",
      },
      { id: "procedure", sql: "CREATE PROCEDURE refresh_stats() LANGUAGE sql AS $$ ANALYZE $$;" },
      { id: "report", sql: "SELECT add_tax (total), count(*) FROM orders;" },
      { id: "nightly", sql: "CALL refresh_stats();" },
      { id: "trigger", sql: "CREATE TRIGGER t BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION add_tax();" },
    ]);
    expect(links).toEqual([
      { source: "function", target: "report", objects: ["add_tax"] },
      { source: "procedure", target: "nightly", objects: ["refresh_stats"] },
      { source: "function", target: "trigger", objects: ["add_tax"] },
    ]);
  });

  it("only links blocks of the same database", () => {
    const links = deriveDependencyLinks(
      [
        { id: "create-main", sql: "CREATE TABLE users (id int);" },
        { id: "create-reporting", sql: "CREATE TABLE users (id int);", databaseId: "reporting" },
        { id: "read-reporting", sql: "SELECT * FROM users;", databaseId: "reporting" },
      ],
      [{ id: "table-main", table: "users" }],
    );
    expect(links.map((link) => `${link.source}->${link.target}`)).toEqual(["create-reporting->read-reporting"]);
  });

  it("never links a block to itself", () => {
    expect(deriveDependencyLinks([{ id: "a", sql: "CREATE TABLE t (x INT); ALTER TABLE t ADD y INT;" }])).toEqual([]);
  });
});
