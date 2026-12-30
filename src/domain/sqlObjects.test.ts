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

  it("does not take a CTE for a table", () => {
    const sql = "WITH recent(id) AS (SELECT id FROM orders), late AS (SELECT * FROM recent) SELECT * FROM late, users";
    expect(analyzeSqlObjects(sql).uses.sort()).toEqual(["orders", "users"]);
  });

  it("scopes a CTE to its statement", () => {
    const sql = "WITH users AS (SELECT 1) SELECT * FROM users; SELECT * FROM users;";
    expect(analyzeSqlObjects(sql).uses).toEqual(["users"]);
  });

  it("knows the FROM of a function call from a table's", () => {
    const sql = "SELECT EXTRACT(year FROM placed_at), SUBSTRING(code FROM 2), a IS DISTINCT FROM b FROM orders";
    expect(analyzeSqlObjects(sql).uses).toEqual(["orders"]);
  });

  it("reads the tables of subqueries, in FROM lists too", () => {
    const sql = "SELECT * FROM (SELECT * FROM customers) c, invoices i WHERE c.id IN (SELECT customer_id FROM refunds)";
    expect(analyzeSqlObjects(sql).uses.sort()).toEqual(["customers", "invoices", "refunds"]);
  });

  it("is not fooled by UPDATE in trigger events and lock clauses", () => {
    const sql = `
      CREATE TRIGGER stamp BEFORE INSERT OR UPDATE OF price ON products FOR EACH ROW EXECUTE FUNCTION touch();
      SELECT * FROM stock FOR UPDATE;
      INSERT INTO prices VALUES (1) ON CONFLICT (id) DO UPDATE SET amount = 2;`;
    const objects = analyzeSqlObjects(sql);
    expect(objects.uses.sort()).toEqual(["prices", "products", "stock"]);
    expect(objects.calls).toContain("touch");
  });

  it("reads quoted and schema-qualified names", () => {
    const sql = 'SELECT * FROM "Sales"."Order Lines" JOIN `crm`.`leads` ON true';
    expect(analyzeSqlObjects(sql).uses).toEqual(["order lines", "leads"]);
  });

  it("finds sequences, materialized views, types and drops", () => {
    const sql = `
      CREATE SEQUENCE IF NOT EXISTS invoice_numbers;
      CREATE MATERIALIZED VIEW monthly AS SELECT nextval('public.invoice_numbers'), * FROM sales;
      CREATE TYPE mood AS ENUM ('happy');
      REFRESH MATERIALIZED VIEW CONCURRENTLY other_view;
      DROP INDEX IF EXISTS old_index, older_index;
      TRUNCATE TABLE ONLY logs;`;
    const objects = analyzeSqlObjects(sql);
    expect(objects.creates).toEqual(["invoice_numbers", "monthly", "mood"]);
    expect(objects.uses.sort()).toEqual(["logs", "old_index", "older_index", "other_view", "sales"]);
  });

  it("reads the tables a routine body uses", () => {
    const sql = `CREATE OR REPLACE FUNCTION archive_orders() RETURNS void AS $fn$
      BEGIN INSERT INTO orders_archive SELECT * FROM orders WHERE shipped; END
    $fn$ LANGUAGE plpgsql;`;
    expect(analyzeSqlObjects(sql)).toMatchObject({ creates: ["archive_orders"], uses: ["orders_archive", "orders"] });
  });

  it("follows a rename and an added foreign key", () => {
    const sql = "ALTER TABLE IF EXISTS clients RENAME TO customers; ALTER TABLE orders ADD FOREIGN KEY (c) REFERENCES customers (id);";
    const objects = analyzeSqlObjects(sql);
    expect(objects.creates).toEqual(["customers"]);
    expect(objects.uses.sort()).toEqual(["clients", "orders"]);
  });

  it("reads the table of an unnamed index and of a MySQL trigger", () => {
    expect(analyzeSqlObjects("CREATE INDEX ON events (at)").uses).toEqual(["events"]);
    const trigger = "CREATE DEFINER=`root`@`%` TRIGGER audit_users AFTER UPDATE ON users FOR EACH ROW BEGIN END";
    expect(analyzeSqlObjects(trigger)).toMatchObject({ creates: ["audit_users"], uses: ["users"] });
  });

  it("reads the tables of a GRANT, not its roles or schemas", () => {
    expect(analyzeSqlObjects("GRANT SELECT ON orders, sales.rates TO clerk; REVOKE ALL ON TABLE logs FROM clerk").uses).toEqual([
      "orders",
      "rates",
      "logs",
    ]);
    const others = "GRANT USAGE ON SCHEMA audit TO clerk; GRANT SELECT ON ALL TABLES IN SCHEMA audit TO clerk; GRANT staff TO clerk";
    expect(analyzeSqlObjects(others).uses).toEqual([]);
  });

  it("never throws on broken SQL", () => {
    expect(() => analyzeSqlObjects("SELECT * FROM (((( WITH AS ( CREATE")).not.toThrow();
  });
});
