/**
 * Pretty-print a block's SQL in the dialect of its database.
 *
 * Built on `sql-formatter`: a hand-written formatter would have to parse every
 * dialect's syntax (dollar quotes, backticks, procedures) to be safe.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { format, type SqlLanguage } from "sql-formatter";
import type { DbEngine } from "./connections";

const FORMATTER_LANGUAGE: Record<DbEngine, SqlLanguage> = {
  postgres: "postgresql",
  mysql: "mysql",
  sqlite: "sqlite",
};

/** `{{favorite}}` references are kept as written, like query parameters. */
const FAVORITE_REFERENCE = { regex: String.raw`\{\{[^{}]+\}\}` };

/** The formatted SQL. Throws, with the formatter's message, on SQL it cannot read. */
export function formatSqlText(sql: string, dialect: DbEngine): string {
  const formatted = format(sql, {
    language: FORMATTER_LANGUAGE[dialect],
    keywordCase: "upper",
    tabWidth: 2,
    paramTypes: { custom: [FAVORITE_REFERENCE] },
  });
  return formatted.endsWith("\n") ? formatted : `${formatted}\n`;
}
