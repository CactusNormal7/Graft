import { describe, expect, it } from "vitest";
import { migrationRollback } from "./migrationRollback";

const rollbackLines = (sql: string, dialect: "sqlite" | "postgres" | "mysql" = "postgres") =>
  migrationRollback("m", sql, dialect).sql.trim().split("\n").slice(1);

describe("migrationRollback", () => {
  it("undoes created objects, last statement first", () => {
    const sql = `
      CREATE TABLE IF NOT EXISTS app.users (id int);
      CREATE UNIQUE INDEX users_email ON app.users (email);
      CREATE VIEW active_users AS SELECT * FROM app.users;
      CREATE SEQUENCE invoice_number;`;
    expect(rollbackLines(sql)).toEqual([
      "DROP SEQUENCE invoice_number;",
      "DROP VIEW active_users;",
      "DROP INDEX app.users_email;",
      "DROP TABLE app.users;",
    ]);
  });

  it("names the table of an index or a trigger where the engine needs it", () => {
    const sql =
      "CREATE INDEX orders_customer ON orders (customer_id); CREATE TRIGGER t1 BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION f()";
    expect(rollbackLines(sql, "mysql")).toEqual(["DROP TRIGGER t1;", "DROP INDEX orders_customer ON orders;"]);
    expect(rollbackLines(sql, "postgres")).toEqual(["DROP TRIGGER t1 ON orders;", "DROP INDEX orders_customer;"]);
  });

  it("undoes added columns and constraints, and renames back", () => {
    const sql = `
      ALTER TABLE orders ADD COLUMN total numeric(10, 2) NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD CONSTRAINT orders_total_positive CHECK (total >= 0);
      ALTER TABLE app.orders RENAME TO purchases;
      ALTER TABLE purchases RENAME COLUMN total TO amount;`;
    expect(rollbackLines(sql)).toEqual([
      "ALTER TABLE purchases RENAME COLUMN amount TO total;",
      "ALTER TABLE purchases RENAME TO orders;",
      "ALTER TABLE orders DROP CONSTRAINT orders_total_positive;",
      "ALTER TABLE orders DROP COLUMN total;",
    ]);
  });

  it("keeps quoted names as written", () => {
    expect(rollbackLines('CREATE TABLE "Order Lines" (id int)')).toEqual(['DROP TABLE "Order Lines";']);
    expect(rollbackLines("CREATE TABLE `order lines` (id int)", "mysql")).toEqual(["DROP TABLE `order lines`;"]);
  });

  it("lists what the text alone can't undo, and counts what it could", () => {
    const rollback = migrationRollback(
      "Seed",
      "CREATE TABLE t (a int); INSERT INTO t VALUES (1); ALTER TABLE t ADD b int, ADD c int; CREATE OR REPLACE VIEW v AS SELECT 1",
      "postgres",
    );
    expect(rollback.reversedCount).toBe(1);
    expect(rollback.sql.trim().split("\n").slice(1)).toEqual([
      "-- To undo by hand: CREATE OR REPLACE VIEW v AS SELECT 1",
      "-- To undo by hand: ALTER TABLE t ADD b int, ADD c int",
      "-- To undo by hand: INSERT INTO t VALUES (1)",
      "DROP TABLE t;",
    ]);
  });

  it("does not undo an unnamed key", () => {
    expect(rollbackLines("ALTER TABLE t ADD PRIMARY KEY (id)")).toEqual([
      "-- To undo by hand: ALTER TABLE t ADD PRIMARY KEY (id)",
    ]);
  });
});
