/**
 * SQL for PostgreSQL objects that have no counterpart on the other engines:
 * materialized views and sequences. Like every generated statement, it opens
 * in a block for review; nothing here runs it.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { SequenceInfo, TableInfo } from "../types";
import { quoteIdent, quoteTableName } from "./sqlFormat";

export interface GeneratedSql {
  title: string;
  sql: string;
}

/** Recompute a materialized view's stored rows. */
export function refreshMaterializedViewSql(view: TableInfo): GeneratedSql {
  const viewSql = quoteTableName(view.name, "postgres");
  return {
    title: `Refresh ${view.name}`,
    sql: [
      "-- CONCURRENTLY keeps the view readable meanwhile, but needs a unique index on it.",
      `REFRESH MATERIALIZED VIEW ${viewSql};`,
    ].join("\n"),
  };
}

/** Where a sequence stands. `last_value` alone misleads: until `is_called`, the next value is `last_value` itself. */
export function sequenceStateSql(sequence: SequenceInfo): GeneratedSql {
  return {
    title: `${sequence.name} state`,
    sql: `SELECT last_value, is_called FROM ${quoteTableName(sequence.name, "postgres")};`,
  };
}

/** Restart a sequence; for one a column owns, the start is set past that column's highest value. */
export function sequenceRestartSql(sequence: SequenceInfo): GeneratedSql {
  const sequenceSql = quoteTableName(sequence.name, "postgres");
  const owner = ownerOf(sequence);
  if (!owner) {
    return {
      title: `Restart ${sequence.name}`,
      sql: `-- choose the next value\nALTER SEQUENCE ${sequenceSql} RESTART WITH 1;`,
    };
  }
  // setval(…, max + 1, false): the next nextval() returns max + 1, past every existing row.
  return {
    title: `Resync ${sequence.name}`,
    sql: [
      `-- Next value after the highest ${owner.column} in ${owner.table} (1 when the table is empty).`,
      `SELECT setval('${sequenceSql.replace(/'/g, "''")}', COALESCE(MAX(${owner.columnSql}), 0) + 1, false)`,
      `FROM ${owner.tableSql};`,
    ].join("\n"),
  };
}

/** The owning column of a sequence, as written in SQL; the owner table shares the sequence's schema. */
function ownerOf(sequence: SequenceInfo) {
  if (!sequence.owned_by) return null;
  const separator = sequence.owned_by.lastIndexOf(".");
  const table = sequence.owned_by.slice(0, separator);
  const column = sequence.owned_by.slice(separator + 1);
  const schemaPrefix = sequence.name.includes(".") ? `${sequence.schema}.` : "";
  return {
    table,
    column,
    tableSql: quoteTableName(`${schemaPrefix}${table}`, "postgres"),
    columnSql: quoteIdent(column, "postgres"),
  };
}
