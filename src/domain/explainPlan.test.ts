import { describe, expect, it } from "vitest";
import type { QueryResult } from "../types";
import { explainAnalyzeRefusal, explainStatement, isFullScan, isMisestimated, parsePlan } from "./explainPlan";

function result(columns: string[], rows: QueryResult["rows"]): QueryResult {
  return { columns, rows, rows_affected: 0, elapsed_ms: 1 };
}

describe("query plans", () => {
  it("explains only the first statement, so the rest of a script never runs", () => {
    expect(explainStatement("-- top\nSELECT 1; DELETE FROM users;", "sqlite")).toBe("EXPLAIN QUERY PLAN SELECT 1");
  });

  it("writes the EXPLAIN statement of each engine, without the final semicolon", () => {
    expect(explainStatement("SELECT 1;\n", "postgres")).toBe("EXPLAIN (FORMAT JSON) SELECT 1");
    expect(explainStatement("SELECT 1", "sqlite")).toBe("EXPLAIN QUERY PLAN SELECT 1");
    expect(explainStatement("SELECT 1", "mysql")).toBe("EXPLAIN SELECT 1");
  });

  it("reads a PostgreSQL JSON plan into a tree", () => {
    const plan = JSON.stringify([
      {
        Plan: {
          "Node Type": "Hash Join",
          "Hash Cond": "(o.customer_id = c.id)",
          "Plan Rows": 120,
          "Total Cost": 42.5,
          Plans: [
            { "Node Type": "Seq Scan", "Relation Name": "orders", "Plan Rows": 1000, "Total Cost": 20 },
            {
              "Node Type": "Index Scan",
              "Relation Name": "customers",
              "Index Name": "customers_pkey",
              "Sort Key": ["id", "name"],
            },
          ],
        },
      },
    ]);
    const tree = parsePlan(result(["QUERY PLAN"], [[plan]]), "postgres")!;
    expect(tree.title).toBe("Hash Join");
    expect(tree.details).toEqual(["Hash Cond: (o.customer_id = c.id)"]);
    expect(tree.estimatedCost).toBe(42.5);
    expect(tree.children.map((child) => child.title)).toEqual([
      "Seq Scan on orders",
      "Index Scan on customers using customers_pkey",
    ]);
    expect(tree.children[1].details).toEqual(["Sort Key: id, name"]);
    expect(isFullScan(tree.children[0])).toBe(true);
    expect(isFullScan(tree.children[1])).toBe(false);
  });

  it("measures a read on PostgreSQL only, never a write", () => {
    expect(explainStatement("SELECT 1;", "postgres", true)).toBe("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1");
    expect(explainAnalyzeRefusal("SELECT * FROM t; DELETE FROM t", "postgres")).toBeNull();
    expect(explainAnalyzeRefusal("DELETE FROM t", "postgres")).toMatch(/change data/);
    expect(explainAnalyzeRefusal("SELECT 1", "sqlite")).toMatch(/PostgreSQL/);
  });

  it("reads real rows and time over all loops, and flags far-off estimates", () => {
    const plan = JSON.stringify([
      {
        Plan: {
          "Node Type": "Nested Loop",
          "Plan Rows": 5,
          "Actual Rows": 4000,
          "Actual Loops": 1,
          "Actual Total Time": 12.5,
          Plans: [
            {
              "Node Type": "Index Scan",
              "Plan Rows": 1,
              "Actual Rows": 2,
              "Actual Loops": 2000,
              "Actual Total Time": 0.004,
            },
          ],
        },
      },
    ]);
    const tree = parsePlan(result(["QUERY PLAN"], [[plan]]), "postgres")!;
    expect(tree).toMatchObject({ actualRows: 4000, actualTimeMs: 12.5 });
    expect(tree.children[0]).toMatchObject({ actualRows: 4000, actualTimeMs: 8 });
    expect(isMisestimated(tree)).toBe(true);
    expect(isMisestimated({ ...tree, estimatedRows: 3000 })).toBe(false);
  });

  it("reads SQLite's plan rows into a tree by parent id", () => {
    const tree = parsePlan(
      result(
        ["id", "parent", "notused", "detail"],
        [
          [2, 0, 0, "SCAN o"],
          [5, 0, 0, "SEARCH c USING INTEGER PRIMARY KEY (rowid=?)"],
          [9, 5, 0, "CORRELATED SCALAR SUBQUERY 1"],
        ],
      ),
      "sqlite",
    )!;
    expect(tree.children.map((child) => child.title)).toEqual([
      "SCAN o",
      "SEARCH c USING INTEGER PRIMARY KEY (rowid=?)",
    ]);
    expect(tree.children[1].children[0].title).toBe("CORRELATED SCALAR SUBQUERY 1");
    expect(isFullScan(tree.children[0])).toBe(true);
  });

  it("leaves other results as tables", () => {
    expect(parsePlan(result(["QUERY PLAN"], [["Seq Scan on t  (cost=0.00..1.00)"]]), "postgres")).toBeNull();
    expect(parsePlan(result(["id"], [[1]]), "sqlite")).toBeNull();
    expect(parsePlan(result(["id"], [[1]]), "mysql")).toBeNull();
  });
});
