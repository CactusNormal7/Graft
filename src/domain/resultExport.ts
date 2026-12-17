/**
 * A query result written as a file or clipboard text: CSV (RFC 4180, for a
 * spreadsheet), JSON (an array of row objects) or a Markdown table (for a
 * ticket, a pull request or a wiki page).
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { QueryResult } from "../types";
import { rowToObject } from "./resultShape";

export type ResultFormat = "csv" | "json" | "markdown";

export const RESULT_FORMAT_EXTENSION: Record<ResultFormat, string> = { csv: "csv", json: "json", markdown: "md" };

/** A field needs quotes when it holds the separator, a quote or a line break. */
const NEEDS_QUOTES = /[",\r\n]/;

export function formatResult(result: QueryResult, format: ResultFormat): string {
  if (format === "csv") return resultAsCsv(result);
  if (format === "markdown") return resultAsMarkdown(result);
  return resultAsJson(result);
}

function resultAsCsv({ columns, rows }: QueryResult): string {
  const lines = [columns, ...rows].map((fields) => fields.map(csvField).join(","));
  // RFC 4180 lines end with CRLF, which every spreadsheet reads.
  return lines.join("\r\n") + "\r\n";
}

/** NULL becomes an empty field; text is quoted only when it must be. */
function csvField(value: string | number | boolean | null): string {
  if (value === null) return "";
  const text = String(value);
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function resultAsJson({ columns, rows }: QueryResult): string {
  const objects = rows.map((row) => rowToObject(row, columns));
  return JSON.stringify(objects, null, 2) + "\n";
}

/** A GitHub-flavoured table; NULL is shown as such so it differs from ''. */
function resultAsMarkdown({ columns, rows }: QueryResult): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const header = line(columns.map(markdownCell));
  const separator = line(columns.map(() => "---"));
  const body = rows.map((row) => line(row.map((value) => markdownCell(value === null ? "NULL" : String(value)))));
  return [header, separator, ...body].join("\n") + "\n";
}

/** A pipe would end the cell and a line break the row. */
function markdownCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}
