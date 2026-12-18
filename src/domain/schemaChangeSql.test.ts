import { describe, expect, it } from "vitest";
import type { ColumnInfo, IndexInfo, TableInfo } from "../types";
import {
  columnChangeRefusal,
  columnChangeSql,
  dropIndexSql,
  foreignKeyRefusal,
  foreignKeySql,
  guessReferencedTable,
  tableChangeSql,
} from "./schemaChangeSql";

const total: ColumnInfo = { name: "total", data_type: "numeric(10,2)", notnull: true, pk: false, default: "0" };
const orders: TableInfo = { name: "app.orders", kind: "table", columns: [total], foreign_keys: [] };
const plainOrders: TableInfo = { ...orders, name: "orders" };
const index = (fields: Partial<IndexInfo>): IndexInfo => ({
  name: "orders_total",
  columns: ["total"],
  unique: false,
  primary: false,
  ...fields,
});

describe("columnChangeSql", () => {
  it("indexes a column under a name built from the table and the column", () => {
    expect(columnChangeSql(orders, total, "index", "postgres")).toEqual({
      title: "Index orders.total",
      sql: 'CREATE INDEX "orders_total_idx" ON "app"."orders" ("total");',
    });
  });

  it("restates the whole column on MySQL, which MODIFY needs", () => {
    expect(columnChangeSql(plainOrders, total, "toggleRequired", "mysql")?.sql).toBe(
      "ALTER TABLE `orders` MODIFY COLUMN `total` numeric(10,2) NULL DEFAULT 0;",
    );
    expect(columnChangeSql(plainOrders, total, "changeType", "mysql")?.sql).toContain(
      "MODIFY COLUMN `total` numeric(10,2) NOT NULL DEFAULT 0;",
    );
  });

  it("alters the column in place on PostgreSQL", () => {
    expect(columnChangeSql(orders, total, "toggleRequired", "postgres")).toEqual({
      title: "Make orders.total optional",
      sql: 'ALTER TABLE "app"."orders" ALTER COLUMN "total" DROP NOT NULL;',
    });
    expect(columnChangeSql(orders, total, "changeType", "postgres")?.sql).toContain(
      'ALTER COLUMN "total" TYPE numeric(10,2);',
    );
  });

  it("refuses what SQLite can't alter in place, and allows the rest", () => {
    expect(columnChangeRefusal("changeType", "sqlite")).toMatch(/rebuild the table/);
    expect(columnChangeSql(plainOrders, total, "toggleRequired", "sqlite")).toBeNull();
    expect(columnChangeSql(plainOrders, total, "rename", "sqlite")?.sql).toContain(
      'ALTER TABLE "orders" RENAME COLUMN "total" TO "total_new";',
    );
    expect(columnChangeSql(plainOrders, total, "drop", "sqlite")?.sql).toBe(
      'ALTER TABLE "orders" DROP COLUMN "total";',
    );
  });
});

describe("tableChangeSql", () => {
  it("adds a placeholder column typed for the engine", () => {
    expect(tableChangeSql(plainOrders, "addColumn", "mysql").sql).toBe(
      "ALTER TABLE `orders` ADD COLUMN `new_column` varchar(255);",
    );
  });

  it("renames a table within its schema and drops a view as a view", () => {
    expect(tableChangeSql(orders, "rename", "postgres").sql).toContain(
      'ALTER TABLE "app"."orders" RENAME TO "orders_new";',
    );
    expect(tableChangeSql({ ...orders, kind: "view" }, "drop", "postgres").sql).toBe('DROP VIEW "app"."orders";');
  });
});

describe("dropIndexSql", () => {
  it("names the index's schema on PostgreSQL and its table on MySQL", () => {
    expect(dropIndexSql(orders, index({}), "postgres")?.sql).toBe('DROP INDEX "app"."orders_total";');
    expect(dropIndexSql(plainOrders, index({}), "mysql")?.sql).toBe("DROP INDEX `orders_total` ON `orders`;");
  });

  it("mentions the constraint a PostgreSQL unique index may belong to", () => {
    expect(dropIndexSql(orders, index({ unique: true }), "postgres")?.sql).toContain("DROP CONSTRAINT");
  });

  it("refuses the primary key's index", () => {
    expect(dropIndexSql(orders, index({ primary: true }), "postgres")).toBeNull();
  });
});

describe("foreign keys", () => {
  const id: ColumnInfo = { name: "id", data_type: "integer", notnull: true, pk: true };
  const customerId: ColumnInfo = { name: "customer_id", data_type: "integer", notnull: true, pk: false };
  const customers: TableInfo = { name: "app.customers", kind: "table", columns: [id], foreign_keys: [] };
  const categories: TableInfo = { name: "categories", kind: "table", columns: [id], foreign_keys: [] };
  const invoices: TableInfo = { name: "app.invoices", kind: "table", columns: [id, customerId], foreign_keys: [] };

  it("guesses the referenced table from the column's name", () => {
    const schema = [customers, categories, invoices];
    expect(guessReferencedTable(customerId, schema)).toBe(customers);
    expect(guessReferencedTable({ ...customerId, name: "categoryId" }, schema)).toBe(categories);
    expect(guessReferencedTable({ ...customerId, name: "owner_id" }, schema)).toBeNull();
    expect(guessReferencedTable(id, schema)).toBeNull();
  });

  it("references the guessed table's primary key", () => {
    expect(foreignKeySql(invoices, customerId, [customers, invoices], "postgres")).toEqual({
      title: "Foreign key invoices.customer_id",
      sql:
        'ALTER TABLE "app"."invoices" ADD CONSTRAINT "invoices_customer_id_fkey"\n' +
        '  FOREIGN KEY ("customer_id") REFERENCES "app"."customers" ("id");',
    });
  });

  it("leaves a placeholder to fill when nothing matches", () => {
    const sql = foreignKeySql(invoices, { ...customerId, name: "owner_id" }, [customers], "mysql")?.sql;
    expect(sql).toContain("-- set the referenced table and column");
    expect(sql).toContain("REFERENCES `referenced_table` (`id`);");
  });

  it("refuses a column that already references a table, and SQLite", () => {
    const linked = { ...invoices, foreign_keys: [{ column: "customer_id", to_table: "customers", to_column: "id" }] };
    expect(foreignKeyRefusal(linked, customerId, "postgres")).toBe("It already references customers.id.");
    expect(foreignKeySql(invoices, customerId, [customers], "sqlite")).toBeNull();
  });
});
