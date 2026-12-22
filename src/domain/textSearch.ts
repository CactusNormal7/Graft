/**
 * The search behind the command palette: every typed word must appear,
 * in any order, case ignored.
 *
 * Pure module: no React, no store, no Tauri.
 */

export function searchWords(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export function containsAllWords(text: string, words: string[]): boolean {
  const lowered = text.toLowerCase();
  return words.every((word) => lowered.includes(word));
}

/** One line of `text` around the first word found, so a match deep inside a
 *  long SQL script can be shown; null when no word is in it. */
export function excerptAround(text: string, words: string[], maxLength: number): string | null {
  const flattened = text.replace(/\s+/g, " ").trim();
  const lowered = flattened.toLowerCase();
  const matchIndexes = words.map((word) => lowered.indexOf(word)).filter((index) => index >= 0);
  if (matchIndexes.length === 0) return null;

  const firstMatch = Math.min(...matchIndexes);
  const start = Math.max(0, firstMatch - Math.floor(maxLength / 3));
  const end = Math.min(flattened.length, start + maxLength);
  return `${start > 0 ? "…" : ""}${flattened.slice(start, end)}${end < flattened.length ? "…" : ""}`;
}
