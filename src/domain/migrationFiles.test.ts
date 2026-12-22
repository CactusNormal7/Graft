import { describe, expect, it } from "vitest";
import { migrationFiles, migrationSlug, migrationsFromFiles } from "./migrationFiles";

describe("migrationSlug", () => {
  it("keeps lowercase ASCII words joined by underscores", () => {
    expect(migrationSlug("Create users (v2)")).toBe("create_users_v2");
    expect(migrationSlug("Ajouter l'index « clients »")).toBe("ajouter_l_index_clients");
  });

  it("falls back to a generic name for a title without letters or digits", () => {
    expect(migrationSlug("—")).toBe("migration");
  });
});

describe("migrationFiles", () => {
  it("numbers the files in order and heads each one with its title", () => {
    const files = migrationFiles([
      { title: "Create users", sql: "CREATE TABLE users (id int);\n\n" },
      { title: "Add orders", sql: "CREATE TABLE orders (id int);" },
    ]);
    expect(files).toEqual([
      { name: "001_create_users.sql", contents: "-- Create users\nCREATE TABLE users (id int);\n" },
      { name: "002_add_orders.sql", contents: "-- Add orders\nCREATE TABLE orders (id int);\n" },
    ]);
  });

  it("widens the numbers past 999 files so they still sort", () => {
    const files = migrationFiles(Array.from({ length: 1000 }, (_, index) => ({ title: `m${index}`, sql: "" })));
    expect(files[0].name).toBe("0001_m0.sql");
  });
});

describe("migrationsFromFiles", () => {
  it("orders the files as a migration tool does, numbers compared as numbers", () => {
    const migrations = migrationsFromFiles([
      { name: "10_add_index.sql", contents: "CREATE INDEX i ON t (a);" },
      { name: "2_create_t.sql", contents: "CREATE TABLE t (a int);" },
      { name: "3_seed-data.sql", contents: "INSERT INTO t VALUES (1);" },
    ]);
    expect(migrations.map((migration) => migration.title)).toEqual(["Create t", "Seed data", "Add index"]);
  });

  it("reads Flyway version prefixes", () => {
    const [migration] = migrationsFromFiles([
      { name: "V1_2__add_email.sql", contents: "ALTER TABLE t ADD email text;" },
    ]);
    expect(migration.title).toBe("Add email");
  });

  it("leaves out rollback files and empty files, and reads up files by their name", () => {
    const migrations = migrationsFromFiles([
      { name: "001_users.up.sql", contents: "CREATE TABLE users (id int);" },
      { name: "001_users.down.sql", contents: "DROP TABLE users;" },
      { name: "002_empty.sql", contents: "\n  \n" },
    ]);
    expect(migrations).toEqual([{ title: "Users", sql: "CREATE TABLE users (id int);" }]);
  });

  it("gives back the titles and SQL of files it wrote", () => {
    const written = migrationFiles([
      { title: "Create users (v2)", sql: "CREATE TABLE users (id int);" },
      { title: "Add orders", sql: "-- keeps comments\nCREATE TABLE orders (id int);" },
    ]);
    expect(migrationsFromFiles(written)).toEqual([
      { title: "Create users (v2)", sql: "CREATE TABLE users (id int);" },
      { title: "Add orders", sql: "-- keeps comments\nCREATE TABLE orders (id int);" },
    ]);
  });

  it("keeps a first comment that is not the migration's title as SQL", () => {
    const [migration] = migrationsFromFiles([{ name: "001_init.sql", contents: "-- Author: Jo\nSELECT 1;" }]);
    expect(migration).toEqual({ title: "Init", sql: "-- Author: Jo\nSELECT 1;" });
  });
});
