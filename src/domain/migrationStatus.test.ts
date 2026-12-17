import { describe, expect, it } from "vitest";
import { fingerprintSql, isMigrationOutstanding, migrationState, recordApplication } from "./migrationStatus";

const SQL = "CREATE TABLE users (\n  id INTEGER PRIMARY KEY\n);";
const TARGET = "billing.db";
const APPLIED_AT = new Date("2026-12-17T10:00:00Z");

describe("fingerprintSql", () => {
  it("ignores whitespace and indentation changes", () => {
    expect(fingerprintSql("CREATE TABLE users (id INTEGER PRIMARY KEY);")).not.toBe(fingerprintSql(SQL));
    expect(fingerprintSql("  CREATE TABLE users (\n\tid INTEGER PRIMARY KEY\n);  ")).toBe(fingerprintSql(SQL));
  });

  it("changes when a word changes", () => {
    expect(fingerprintSql(SQL.replace("users", "accounts"))).not.toBe(fingerprintSql(SQL));
  });
});

describe("migrationState", () => {
  const application = recordApplication(SQL, TARGET, APPLIED_AT);

  it("records when and where the migration ran", () => {
    expect(application).toMatchObject({ appliedAt: "2026-12-17T10:00:00.000Z", target: TARGET });
  });

  it("is pending until applied", () => {
    expect(migrationState(undefined, SQL, TARGET)).toBe("pending");
  });

  it("is applied while the SQL and the database are unchanged", () => {
    expect(migrationState(application, `${SQL}\n`, TARGET)).toBe("applied");
  });

  it("is edited once the SQL changes", () => {
    expect(migrationState(application, `${SQL}\nCREATE INDEX users_id ON users (id);`, TARGET)).toBe("edited");
  });

  it("is applied elsewhere when the project now points at another database", () => {
    expect(migrationState(application, SQL, "staging.db")).toBe("appliedElsewhere");
  });

  it("counts everything but applied as still to run", () => {
    expect(isMigrationOutstanding("applied")).toBe(false);
    expect(isMigrationOutstanding("edited")).toBe(true);
    expect(isMigrationOutstanding("pending")).toBe(true);
    expect(isMigrationOutstanding("appliedElsewhere")).toBe(true);
  });
});
