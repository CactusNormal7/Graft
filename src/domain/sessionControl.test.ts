import { describe, expect, it } from "vitest";
import { sessionIdColumns, sessionIdOf, stopSessionSql } from "./sessionControl";

describe("sessionIdColumns", () => {
  it("finds PostgreSQL backend ids", () => {
    const columns = ["blocked_pid", "blocked_query", "blocking_pid", "pid_count"];
    expect(sessionIdColumns(columns, "postgres")).toEqual([
      { name: "blocked_pid", index: 0 },
      { name: "blocking_pid", index: 2 },
    ]);
  });

  it("trusts a MySQL `id` only in a processlist", () => {
    expect(sessionIdColumns(["id", "user", "host", "command"], "mysql")).toEqual([{ name: "id", index: 0 }]);
    expect(sessionIdColumns(["id", "name"], "mysql")).toEqual([]);
    expect(sessionIdColumns(["session_id", "trx_state"], "mysql")).toEqual([{ name: "session_id", index: 0 }]);
  });

  it("finds nothing on SQLite, which has no sessions to stop", () => {
    expect(sessionIdColumns(["pid"], "sqlite")).toEqual([]);
  });
});

describe("sessionIdOf", () => {
  it("only keeps whole numbers", () => {
    expect(sessionIdOf(4242)).toBe("4242");
    expect(sessionIdOf("17")).toBe("17");
    expect(sessionIdOf("1; DROP TABLE t")).toBeNull();
    expect(sessionIdOf(null)).toBeNull();
    expect(sessionIdOf(1.5)).toBeNull();
  });
});

describe("stopSessionSql", () => {
  it("cancels the statement and leaves ending the session commented out", () => {
    expect(stopSessionSql("42", "postgres")).toContain("SELECT pg_cancel_backend(42);\n-- Ends");
    expect(stopSessionSql("42", "postgres")).toContain("-- SELECT pg_terminate_backend(42);");
    expect(stopSessionSql("42", "mysql")).toContain("KILL QUERY 42;\n-- Ends");
  });
});
