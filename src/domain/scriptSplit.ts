/**
 * Cutting a script into one piece per statement, as written: comments stay
 * with the statement they introduce, and each piece keeps its `;`. Used to
 * split a block into a chain of blocks.
 *
 * Unlike `splitStatements` (which only needs to read statements), this keeps
 * the user's text and refuses what it cannot cut safely.
 *
 * Pure module: no React, no store, no Tauri.
 */

const QUOTE_CHARACTERS = new Set(["'", '"', "`"]);
/** `$$` or `$tag$`: PostgreSQL's quoting for function bodies. */
const DOLLAR_QUOTE = /^\$[A-Za-z_]*\$/;

export type ScriptSplit = { isSplittable: true; statements: string[] } | { isSplittable: false; reason: string };

/** A trigger or routine whose body is a BEGIN … END block holds `;` that do
 *  not end it. Without a parser, such a script is left alone. */
const ROUTINE_WITH_BEGIN_BODY =
  /^create\s+(?:or\s+replace\s+)?(?:definer\s*=\s*\S+\s+)?(?:temp(?:orary)?\s+)?(?:trigger|procedure|function|event)\b[\s\S]*\bbegin\b/i;

export function splitScript(sql: string): ScriptSplit {
  const pieces = cutAtSemicolons(sql);
  const statements: string[] = [];
  for (const piece of pieces) {
    const code = withoutComments(piece).trim();
    if (code === "" || code === ";") {
      // A trailing comment belongs with the last statement.
      if (statements.length > 0 && piece.trim() !== "") statements[statements.length - 1] += `\n${piece.trim()}`;
      continue;
    }
    if (ROUTINE_WITH_BEGIN_BODY.test(code)) {
      return { isSplittable: false, reason: "It defines a trigger or a routine with a BEGIN … END body." };
    }
    statements.push(piece.trim());
  }
  if (statements.length < 2) return { isSplittable: false, reason: "It holds a single statement." };
  return { isSplittable: true, statements };
}

/** The script cut after each `;` that is outside quotes and comments. */
function cutAtSemicolons(sql: string): string[] {
  const pieces: string[] = [];
  let pieceStart = 0;
  let index = 0;
  while (index < sql.length) {
    const skipped = endOfQuotedOrComment(sql, index);
    if (skipped !== null) {
      index = skipped;
      continue;
    }
    index += 1;
    if (sql[index - 1] === ";") {
      pieces.push(sql.slice(pieceStart, index));
      pieceStart = index;
    }
  }
  pieces.push(sql.slice(pieceStart));
  return pieces;
}

/** Where the quoted text or comment starting at `index` ends, or null when
 *  none starts there. An unclosed one runs to the end of the script. */
function endOfQuotedOrComment(sql: string, index: number): number | null {
  const closeAfter = (closing: string, from: number) => {
    const end = sql.indexOf(closing, from);
    return end === -1 ? sql.length : end + closing.length;
  };
  if (sql.startsWith("--", index)) return closeAfter("\n", index);
  if (sql.startsWith("/*", index)) return closeAfter("*/", index + 2);
  const character = sql[index];
  if (QUOTE_CHARACTERS.has(character)) return closeAfter(character, index + 1);
  const dollarQuote = character === "$" ? sql.slice(index).match(DOLLAR_QUOTE)?.[0] : undefined;
  if (dollarQuote) return closeAfter(dollarQuote, index + dollarQuote.length);
  return null;
}

function withoutComments(piece: string): string {
  return piece.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}
