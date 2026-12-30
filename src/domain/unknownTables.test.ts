import { describe, expect, it } from "vitest";
import { findUnknownTables } from "./unknownTables";

const known = new Set(["users", "orders"]);
const unknownNames = (sql: string) => findUnknownTables(sql, known).map((table) => table.name);

describe("unknown tables", () => {
  it("flags a misspelt table, at its place in the SQL", () => {
    const sql = "SELECT *\nFROM users u JOIN ordres o ON o.user_id = u.id";
    expect(findUnknownTables(sql, known)).toEqual([
      { from: sql.indexOf("ordres"), to: sql.indexOf("ordres") + 6, name: "ordres" },
    ]);
  });

  it("knows quoted, schema-qualified and differently cased names", () => {
    expect(unknownNames('SELECT * FROM public."Users"; INSERT INTO ORDERS VALUES (1)')).toEqual([]);
  });

  it("stays quiet on CTEs, function arguments, table functions and system catalogs", () => {
    expect(unknownNames("WITH recent AS (SELECT * FROM orders) SELECT * FROM recent")).toEqual([]);
    expect(unknownNames("SELECT EXTRACT(year FROM created_at), TRIM(' ' FROM name) FROM users")).toEqual([]);
    expect(unknownNames("SELECT * FROM generate_series(1, 3)")).toEqual([]);
    expect(unknownNames("SELECT * FROM information_schema.tables JOIN pg_class ON true")).toEqual([]);
    expect(unknownNames("SELECT * FROM sqlite_master")).toEqual([]);
  });

  it("does not read UPDATE clauses as tables", () => {
    expect(unknownNames("SELECT * FROM users FOR UPDATE OF users")).toEqual([]);
    expect(unknownNames("INSERT INTO users VALUES (1) ON DUPLICATE KEY UPDATE name = 'x'")).toEqual([]);
    expect(unknownNames("INSERT INTO users VALUES (1) ON CONFLICT DO UPDATE SET name = 'x'")).toEqual([]);
  });

  it("ignores names in comments and strings, but still finds tables in subqueries", () => {
    expect(unknownNames("-- FROM nowhere\nSELECT 'from nowhere' FROM users")).toEqual([]);
    expect(unknownNames("SELECT * FROM users WHERE id IN (SELECT user_id FROM payments)")).toEqual(["payments"]);
  });
});

describe("unknown tables, read from the tokens", () => {
  it("underlines a whole qualified name and skips strings with escapes", () => {
    const sql = "SELECT E'it\\'s FROM ghosts' FROM sales.ordres";
    expect(findUnknownTables(sql, known)).toEqual([
      { from: sql.indexOf("sales.ordres"), to: sql.length, name: "ordres" },
    ]);
  });

  it("knows a CTE with a column list, and scopes it to its statement", () => {
    expect(unknownNames("WITH totals(n) AS (SELECT count(*) FROM orders) SELECT n FROM totals")).toEqual([]);
    expect(unknownNames("WITH totals AS (SELECT 1) SELECT * FROM totals; SELECT * FROM totals")).toEqual(["totals"]);
  });

  it("flags a misspelt table in a routine body and after IS DISTINCT FROM", () => {
    expect(unknownNames("DO $$ BEGIN DELETE FROM userz; END $$")).toEqual(["userz"]);
    expect(unknownNames("SELECT * FROM users WHERE a IS DISTINCT FROM b")).toEqual([]);
  });
});

describe("unknown tables and INTO", () => {
  it("flags the table of an INSERT, not a PL/pgSQL variable", () => {
    expect(unknownNames("INSERT IGNORE INTO userz VALUES (1)")).toEqual(["userz"]);
    expect(unknownNames("DO $$ DECLARE n int; BEGIN SELECT count(*) INTO n FROM users; END $$")).toEqual([]);
  });
});

describe("unknown tables and GRANT", () => {
  it("never takes a role for a table", () => {
    expect(unknownNames('REVOKE INSERT ON users FROM "clerk"; SELECT * FROM userz')).toEqual(["userz"]);
  });
});
