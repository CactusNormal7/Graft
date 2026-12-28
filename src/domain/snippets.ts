import type { Snippet } from "../types";

/** Matches a `{{ name }}` favorite-block reference (its name captured), or a
 *  comment or string literal: braces in there are the user's own text, and a
 *  value written as a literal must reach the database untouched. */
const SNIPPET_REF = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

/** Characters a favorite name may NOT contain (complement of the reference's). */
const INVALID_NAME_CHARS = /[^A-Za-z0-9_.-]+/g;

/** Turn a free-form label ("Recent users 2") into a name `{{…}}` can reference
 *  ("Recent_users_2"). Returns "" when nothing usable remains. */
export function toSnippetName(label: string): string {
  return label.trim().replace(INVALID_NAME_CHARS, "_").replace(/^_+|_+$/g, "");
}

/**
 * Replace `{{name}}` references with the referenced favorite's SQL, wrapped in
 * parentheses so it drops straight into a subquery position:
 *
 *   SELECT * FROM {{recent_users}} WHERE country = 'FR'
 *     → SELECT * FROM (SELECT * FROM users WHERE ...) WHERE country = 'FR'
 *
 * Nested references resolve recursively. A reference that is already being
 * expanded (direct or mutual recursion) is left untouched rather than looping,
 * as is an unknown name — so the database reports a clear error instead of the
 * editor silently producing something unexpected.
 */
export function expandSnippets(
  sql: string,
  snippets: Snippet[],
  seen: ReadonlySet<string> = new Set(),
  depth = 0,
): string {
  if (depth > 10) return sql;
  return sql.replace(SNIPPET_REF, (match, rawName: string | undefined) => {
    if (rawName === undefined) return match; // a comment or a string
    const name = rawName.trim();
    if (seen.has(name)) return match; // cycle → leave as written
    const snippet = snippets.find((s) => s.name === name);
    if (!snippet) return match; // unknown → leave as written
    const body = snippet.sql.trim().replace(/;\s*$/, "");
    const inner = expandSnippets(
      body,
      snippets,
      new Set([...seen, name]),
      depth + 1,
    );
    return `(${inner})`;
  });
}
