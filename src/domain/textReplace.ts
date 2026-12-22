/**
 * Find and replace across blocks: plain text (never a regular expression the
 * user has to escape), optionally case-sensitive or limited to whole words.
 *
 * Pure module: no React, no store, no Tauri.
 */

export interface TextQuery {
  text: string;
  isCaseSensitive: boolean;
  /** Only match where the text is not part of a longer identifier. */
  isWholeWord: boolean;
}

/** Characters that continue an identifier (`$` is legal in SQL names), and the rest. */
const IDENTIFIER_CHARACTER = "[\\w$]";
const OTHER_CHARACTER = "[^\\w$]";

/** The pattern for `query`, or null when there is nothing to look for. The
 *  first group is the character before a whole-word match, kept on replace. */
function patternOf(query: TextQuery): RegExp | null {
  if (query.text === "") return null;
  const escaped = query.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const flags = query.isCaseSensitive ? "g" : "gi";
  // A lookbehind would be simpler, but older macOS webviews lack it.
  if (query.isWholeWord) return new RegExp(`(^|${OTHER_CHARACTER})${escaped}(?!${IDENTIFIER_CHARACTER})`, flags);
  return new RegExp(`()${escaped}`, flags);
}

export function countMatches(text: string, query: TextQuery): number {
  const pattern = patternOf(query);
  return pattern ? (text.match(pattern) ?? []).length : 0;
}

/** `text` with every match replaced by `replacement`, taken literally. */
export function replaceMatches(text: string, query: TextQuery, replacement: string): string {
  const pattern = patternOf(query);
  if (!pattern) return text;
  return text.replace(pattern, (_match, before: string) => before + replacement);
}
