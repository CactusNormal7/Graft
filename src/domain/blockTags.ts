/**
 * Block tags: short labels (`perf`, `v2.3`, `to-review`) that group blocks
 * across the canvas, for the sidebar filter and the palette search.
 *
 * Pure module: no React, no store, no Tauri.
 */

export const MAX_TAG_LENGTH = 32;
const TAG_SEPARATORS = /[,\s]+/;

/** `#To Review ` → `to-review`: lowercase, no leading `#`, dashes for spaces. */
export function normalizeTag(rawTag: string): string {
  return rawTag.trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "-").slice(0, MAX_TAG_LENGTH);
}

/** Tags typed in one input, separated by commas or spaces. */
export function parseTags(input: string): string[] {
  return uniqueTags(input.split(TAG_SEPARATORS).map(normalizeTag));
}

/** `existing` followed by the new ones of `added`, without duplicates. */
export function withTags(existing: string[], added: string[]): string[] {
  return uniqueTags([...existing, ...added]);
}

/** Every tag used by `blocks`, sorted. */
export function collectTags(blocks: { tags?: string[] }[]): string[] {
  return uniqueTags(blocks.flatMap((block) => block.tags ?? [])).sort();
}

/** Tags as the palette searches them: `#perf #v2.3`. */
export function tagsSearchText(tags: string[] | undefined): string {
  return (tags ?? []).map((tag) => `#${tag}`).join(" ");
}

function uniqueTags(tags: string[]): string[] {
  return [...new Set(tags.filter((tag) => tag !== ""))];
}
