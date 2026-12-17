/**
 * A query result written as a file or clipboard text: CSV (RFC 4180, for a
 * spreadsheet) or JSON (an array of row objects).
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { QueryResult } from "../types";
import { rowToObject } from "./resultShape";

export type ResultFormat = "csv" | "json";

export const RESULT_FORMAT_EXTENSION: Record<ResultFormat, string> = { csv: "csv", json: "json" };

/** A field needs quotes when it holds the separator, a quote or a line break. */
const NEEDS_QUOTES = /[",\r\n]/;

export function formatResult(result: QueryResult, format: ResultFormat): string {
  return format === "csv" ? resultAsCsv(result) : resultAsJson(result);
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
