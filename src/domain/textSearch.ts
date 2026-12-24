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

/** How well a title answers the search, best first: it is what was typed (0),
 *  it holds every word (1), or the words were found elsewhere (2). */
function titleMatchRank(title: string, words: string[]): number {
  if (searchWords(title).join(" ") === words.join(" ")) return 0;
  return containsAllWords(title, words) ? 1 : 2;
}

/** Best titles first, without mixing sections: the section holding the best
 *  title leads, and equal ranks keep their order. */
export function bestTitlesFirst<Entry extends { label: string; section: string }>(
  entries: Entry[],
  words: string[],
): Entry[] {
  const sections = new Map<string, { entry: Entry; rank: number }[]>();
  for (const entry of entries) {
    const ranked = { entry, rank: titleMatchRank(entry.label, words) };
    sections.set(entry.section, [...(sections.get(entry.section) ?? []), ranked]);
  }
  return [...sections.values()]
    .map((section) => section.sort((a, b) => a.rank - b.rank))
    .sort((a, b) => a[0].rank - b[0].rank)
    .flat()
    .map(({ entry }) => entry);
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
