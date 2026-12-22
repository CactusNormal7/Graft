import { describe, expect, it } from "vitest";
import { firstStatement, mayModifyDatabase, splitStatements } from "./sqlStatements";

describe("SQL statements", () => {
  it("does not cut a statement at a semicolon or a dash inside quotes", () => {
    expect(firstStatement("SELECT ';--', 'it''s' /* note */ FROM t; DROP TABLE t")).toBe(
      "SELECT ';--', 'it''s'   FROM t",
    );
  });

  it("splits a script and drops empty statements and comments", () => {
    expect(splitStatements("-- setup\nBEGIN;;\nUPDATE t SET a = 1;\n/* done */")).toEqual([
      "BEGIN",
      "UPDATE t SET a = 1",
    ]);
  });

  it("treats plain reads as harmless", () => {
    expect(mayModifyDatabase("SELECT * FROM users; -- DELETE later")).toBe(false);
    expect(mayModifyDatabase("WITH recent AS (SELECT 1) SELECT 'delete' FROM recent")).toBe(false);
    expect(mayModifyDatabase("(SELECT 1) UNION (SELECT 2)")).toBe(false);
    expect(mayModifyDatabase("SHOW TABLES")).toBe(false);
  });

  it("flags data and schema changes, even after a read", () => {
    expect(mayModifyDatabase("SELECT 1; DELETE FROM users")).toBe(true);
    expect(mayModifyDatabase("WITH gone AS (DELETE FROM t RETURNING id) SELECT * FROM gone")).toBe(true);
    expect(mayModifyDatabase("create index on users (email)")).toBe(true);
    expect(mayModifyDatabase("CALL refresh_stats()")).toBe(true);
  });

  it("knows that EXPLAIN ANALYZE really runs what it explains", () => {
    expect(mayModifyDatabase("EXPLAIN DELETE FROM users")).toBe(false);
    expect(mayModifyDatabase("EXPLAIN ANALYZE SELECT * FROM users")).toBe(false);
    expect(mayModifyDatabase("EXPLAIN ANALYZE DELETE FROM users")).toBe(true);
    expect(mayModifyDatabase("explain (analyze, buffers, format json) update users set a = 1")).toBe(true);
  });
});
