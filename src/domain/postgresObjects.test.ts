import { describe, expect, it } from "vitest";
import { refreshMaterializedViewSql, sequenceRestartSql, sequenceStateSql } from "./postgresObjects";
import type { SequenceInfo, TableInfo } from "../types";

const sequence = (overrides: Partial<SequenceInfo> = {}): SequenceInfo => ({
  name: "invoice_numbers",
  schema: "public",
  data_type: "bigint",
  increment: 1,
  ...overrides,
});

describe("PostgreSQL objects", () => {
  it("refreshes a materialized view, quoting each part of its name", () => {
    const view = { name: "reports.daily_totals", kind: "view", materialized: true } as TableInfo;
    expect(refreshMaterializedViewSql(view).sql).toContain('REFRESH MATERIALIZED VIEW "reports"."daily_totals";');
  });

  it("reads a sequence's state with is_called", () => {
    expect(sequenceStateSql(sequence()).sql).toBe('SELECT last_value, is_called FROM "invoice_numbers";');
  });

  it("restarts a free sequence at a value to choose", () => {
    expect(sequenceRestartSql(sequence()).sql).toBe(
      '-- choose the next value\nALTER SEQUENCE "invoice_numbers" RESTART WITH 1;',
    );
  });

  it("resyncs an owned sequence past its column's highest value, in the sequence's schema", () => {
    const owned = sequence({ name: "billing.orders_id_seq", schema: "billing", owned_by: "orders.id" });
    expect(sequenceRestartSql(owned)).toEqual({
      title: "Resync billing.orders_id_seq",
      sql: [
        "-- Next value after the highest id in orders (1 when the table is empty).",
        `SELECT setval('"billing"."orders_id_seq"', COALESCE(MAX("id"), 0) + 1, false)`,
        'FROM "billing"."orders";',
      ].join("\n"),
    });
  });
});
