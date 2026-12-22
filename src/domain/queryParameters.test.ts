import { describe, expect, it } from "vitest";
import { bindQueryParameters, findQueryParameters, planBlockRun, queryParameterNames } from "./queryParameters";

describe("query parameters", () => {
  it("cuts the SQL around each :name, keeping repeated names", () => {
    expect(findQueryParameters("SELECT * FROM t WHERE a = :id OR b = :id AND c > :since")).toEqual({
      fragments: ["SELECT * FROM t WHERE a = ", " OR b = ", " AND c > ", ""],
      names: ["id", "id", "since"],
    });
    expect(queryParameterNames("SELECT :b, :a, :b")).toEqual(["b", "a"]);
  });

  it("ignores casts, slices, strings, quoted names and comments", () => {
    const sql = [
      "SELECT created_at::date, arr[1:n], tags[lo:hi], ':not' AS a, \":nor\", `:this`",
      "-- :comment",
      "/* :block */ FROM t WHERE id=:id",
    ].join("\n");
    expect(queryParameterNames(sql)).toEqual(["id"]);
  });

  it("ignores PostgreSQL dollar-quoted bodies but not $1 placeholders", () => {
    const sql = "CREATE FUNCTION f() RETURNS int AS $body$ SELECT :x $body$ LANGUAGE sql; SELECT $$ :y $$, $1, :z";
    expect(queryParameterNames(sql)).toEqual(["z"]);
  });

  it("finds nothing in SQL without parameters, or in MySQL assignments", () => {
    expect(findQueryParameters("SELECT 1")).toEqual({ fragments: ["SELECT 1"], names: [] });
    expect(queryParameterNames("SELECT @total := 1")).toEqual([]);
  });

  it("binds one value per occurrence, and refuses missing or empty values", () => {
    const parameterized = findQueryParameters("SELECT :a, :b, :a");
    expect(bindQueryParameters(parameterized, { a: "1", b: "x" })).toEqual({
      kind: "bound",
      statement: { fragments: ["SELECT ", ", ", ", ", ""], values: ["1", "x", "1"] },
    });
    expect(bindQueryParameters(parameterized, { a: "1", b: "" })).toEqual({ kind: "missingValues", names: ["b"] });
    expect(bindQueryParameters(parameterized, { a: null, b: "x" })).toMatchObject({
      kind: "bound",
      statement: { values: [null, "x", null] },
    });
  });

  it("plans a run: scripts as is, one bound statement, or a refusal that says why", () => {
    expect(planBlockRun("SELECT 1; SELECT 2")).toEqual({ kind: "script" });
    expect(planBlockRun("SELECT * FROM t WHERE id = :id;", { id: "4" })).toEqual({
      kind: "parameterized",
      statement: { fragments: ["SELECT * FROM t WHERE id = ", ";"], values: ["4"] },
    });
    expect(planBlockRun("SELECT :a, :b", { a: "1" })).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining(":b"),
    });
    expect(planBlockRun("SELECT :a; SELECT 2", { a: "1" })).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("single statement"),
    });
  });
});
