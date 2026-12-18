import { describe, expect, it } from "vitest";
import { migrationFiles, migrationSlug } from "./migrationFiles";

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
