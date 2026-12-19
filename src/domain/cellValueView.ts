/**
 * How the value viewer shows one result cell in full: JSON objects and
 * arrays (stored as text, as JSON and JSONB columns come back) pretty-printed,
 * anything else as is.
 *
 * Pure module: no React, no store, no Tauri.
 */
type CellValue = string | number | boolean | null;

export interface CellValueView {
  text: string;
  isJson: boolean;
  /** Characters of the value as the database returned it. */
  length: number;
}

const JSON_INDENT = 2;
const JSON_OPENERS = ["{", "["];

export function viewCellValue(value: CellValue): CellValueView {
  if (value === null) return { text: "NULL", isJson: false, length: 0 };
  const raw = String(value);
  const pretty = prettyJson(raw);
  return { text: pretty ?? raw, isJson: pretty !== null, length: raw.length };
}

/** Pretty-printed JSON for an object or an array; null for anything else. */
function prettyJson(raw: string): string | null {
  const trimmed = raw.trim();
  if (!JSON_OPENERS.includes(trimmed.charAt(0))) return null;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, JSON_INDENT);
  } catch {
    // Text that merely starts like JSON: shown as typed.
    return null;
  }
}
