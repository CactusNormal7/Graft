import { describe, expect, it } from "vitest";
import type { DbConnection } from "./connections";
import {
  MAIN_DATABASE_NAME,
  databaseChoices,
  findDatabaseConnection,
  findDatabaseName,
  uniqueDatabaseName,
  type ProjectDatabase,
} from "./projectDatabases";

const main: DbConnection = { engine: "sqlite", path: "/work/app.db" };
const analytics: ProjectDatabase = {
  id: "database-analytics",
  name: "Analytics",
  connection: {
    engine: "postgres",
    host: "localhost",
    port: 5432,
    database: "analytics",
    user: "me",
    sslMode: "prefer",
  },
};

describe("project databases", () => {
  it("lists the main database first", () => {
    expect(databaseChoices(main, [analytics]).map((choice) => [choice.id, choice.name])).toEqual([
      [null, MAIN_DATABASE_NAME],
      ["database-analytics", "Analytics"],
    ]);
    expect(databaseChoices(null, [analytics])).toHaveLength(1);
  });

  it("resolves a block's database, the main one by default", () => {
    expect(findDatabaseConnection(main, [analytics], undefined)).toBe(main);
    expect(findDatabaseConnection(main, [analytics], null)).toBe(main);
    expect(findDatabaseConnection(main, [analytics], "database-analytics")).toBe(analytics.connection);
  });

  it("never falls back to another database for one the project lost", () => {
    expect(findDatabaseConnection(main, [analytics], "database-removed")).toBeNull();
    expect(findDatabaseName([analytics], "database-removed")).toBeUndefined();
    expect(findDatabaseName([analytics], undefined)).toBe(MAIN_DATABASE_NAME);
  });

  it("keeps database names unique, ignoring case", () => {
    expect(uniqueDatabaseName([analytics], "  Reporting ")).toBe("Reporting");
    expect(uniqueDatabaseName([analytics], "analytics")).toBe("analytics 2");
    expect(uniqueDatabaseName([analytics], "main")).toBe("main 2");
    expect(uniqueDatabaseName([analytics], "Analytics", analytics.id)).toBe("Analytics");
    expect(uniqueDatabaseName([], "")).toBe("Database");
  });
});
