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

  it("never links a block to itself", () => {
    expect(deriveDependencyLinks([{ id: "a", sql: "CREATE TABLE t (x INT); ALTER TABLE t ADD y INT;" }])).toEqual([]);
  });
});
