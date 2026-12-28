/**
 * A CSV file turned into INSERT statements for one table, to review in a
 * script block before running. The first line names the columns; the table
 * is the one named like the file, else the table whose columns fit the
 * header best.
 *
 * Every value is written as a quoted string and the server converts it to the
 * column's type, the way it does for a typed literal. An empty field without
 * quotes becomes NULL; `""` stays an empty string.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbSchema, TableInfo } from "../types";
import type { DbEngine } from "./connections";
import { ignoredColumnsWarnings, matchTable, type InsertScript } from "./orm";
import { quoteIdent, quoteTableName, sqlLiteral } from "./sqlFormat";

/** A field: its text, or null when it was empty and unquoted. */
export type CsvField = string | null;

const DELIMITERS = [",", ";", "\t"] as const;
const BYTE_ORDER_MARK = "\uFEFF";
/** Rows per INSERT: keeps each statement readable and within server limits. */
const ROWS_PER_INSERT = 100;
/** Beyond this, the script block itself becomes the bottleneck. */
export const MAX_IMPORTED_ROWS = 10_000;
const INDENT = "  ";

/** The delimiter used most often on the first line, outside quotes. */
export function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, "");
  const counts = DELIMITERS.map((delimiter) => firstLine.split(delimiter).length - 1);
  const best = counts.indexOf(Math.max(...counts));
  return counts[best] > 0 ? DELIMITERS[best] : ",";
}

/** RFC 4180 parsing: quoted fields may hold the delimiter, `""` and line
 *  breaks. Blank lines are skipped. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): CsvField[][] {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;
  const rows: CsvField[][] = [];
  let row: CsvField[] = [];
  let field = "";
  let isQuoted = false;
  let isInsideQuotes = false;

  const endField = () => {
    row.push(field === "" && !isQuoted ? null : field);
    field = "";
    isQuoted = false;
  };
  const endRow = () => {
    endField();
    const isBlankLine = row.length === 1 && row[0] === null;
    if (!isBlankLine) rows.push(row);
    row = [];
  };

  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (isInsideQuotes) {
      if (character !== '"') field += character;
      else if (source[index + 1] === '"') {
        field += '"';
        index++;
      } else isInsideQuotes = false;
    } else if (character === '"') {
      isInsideQuotes = true;
      isQuoted = true;
    } else if (character === delimiter) endField();
    else if (character === "\n") endRow();
    else if (character !== "\r") field += character;
  }
  if (field !== "" || isQuoted || row.length > 0) endRow();
  return rows;
}

/** `orders.csv` → `orders`. */
function fileStem(fileName: string): string {
  return fileName.replace(/\.[^.]*$/, "");
}

/** The table named like the file (with or without its schema), else the one
 *  whose columns fit the header best. */
function findTargetTable(fileName: string, header: string[], schema: DbSchema): TableInfo | null {
  const stem = fileStem(fileName).toLowerCase();
  const named = schema.find(
    (table) =>
      table.kind === "table" && [table.name, table.name.split(".").pop()].some((name) => name?.toLowerCase() === stem),
  );
  return named ?? matchTable(header, schema);
}

export function csvToInserts(text: string, fileName: string, schema: DbSchema, dialect: DbEngine): InsertScript {
  const [headerRow, ...dataRows] = parseCsv(text);
  if (!headerRow || dataRows.length === 0) {
    return { sql: "", warnings: ["Expected a header line naming the columns, then at least one row."] };
  }
  const header = headerRow.map((name, index) => name?.trim() || `column_${index + 1}`);
  const warnings: string[] = [];

  const table = findTargetTable(fileName, header, schema);
  const tableName = table?.name ?? fileStem(fileName);
  warnings.push(
    table ? `Rows go into "${table.name}".` : `No table matches this file: "${tableName}" is taken from the file name.`,
  );

  const columnIndexes = header
    .map((name, index) => ({ name, index }))
    .filter(
      ({ name }) =>
        !table ||
        table.columns.some((column) => !column.computed && column.name.toLowerCase() === name.toLowerCase()),
    );
  const ignored = header.filter((name) => !columnIndexes.some((kept) => kept.name === name));
  if (table) warnings.push(...ignoredColumnsWarnings(ignored, table));
  if (columnIndexes.length === 0) return { sql: "", warnings };

  const wellFormed = dataRows.filter((row) => row.length === header.length);
  const malformedCount = dataRows.length - wellFormed.length;
  if (malformedCount > 0) warnings.push(`Skipped ${malformedCount} row(s) without ${header.length} fields.`);
  if (wellFormed.length > MAX_IMPORTED_ROWS) {
    warnings.push(`Only the first ${MAX_IMPORTED_ROWS} of ${wellFormed.length} rows are included.`);
  }
  const imported = wellFormed.slice(0, MAX_IMPORTED_ROWS);

  const valueTuples = imported.map(
    (row) => `(${columnIndexes.map(({ index }) => sqlLiteral(row[index], dialect)).join(", ")})`,
  );
  const prefix =
    `INSERT INTO ${quoteTableName(tableName, dialect)} ` +
    `(${columnIndexes.map(({ name }) => quoteIdent(name, dialect)).join(", ")}) VALUES`;
  const statements: string[] = [];
  for (let start = 0; start < valueTuples.length; start += ROWS_PER_INSERT) {
    const batch = valueTuples.slice(start, start + ROWS_PER_INSERT);
    statements.push(`${prefix}\n${batch.map((tuple) => INDENT + tuple).join(",\n")};`);
  }
  return { sql: statements.join("\n\n") + "\n", warnings };
}
