/**
 * Blocks holding changes made in a result's rows, written as SQL to review.
 * Unlike any other script, running one twice is never harmless: it would add
 * the same rows again. The block remembers what it is and when it was
 * applied, in the project file too, so that only a deliberate launch of that
 * block writes its changes.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { fingerprintSql } from "./migrationStatus";
import { tokenizeSql } from "./sqlLexer";
import { mayModifyDatabase, splitStatements } from "./sqlStatements";
import { isTransactionScript } from "./transactionScript";

export interface RowChanges {
  /** Fingerprint of the SQL Graft wrote, to notice later edits. */
  sqlFingerprint: string;
  /** ISO timestamp of the last time the whole block ran without error. */
  appliedAt?: string;
}

interface RowChangesHolder {
  sql: string;
  rowChanges?: RowChanges;
}

/** Fresh changes, not applied yet. */
export function rowChangesWrittenAs(sql: string): RowChanges {
  return { sqlFingerprint: fingerprintSql(sql) };
}

/** Whether running the block writes row changes. Left with no change, or
 *  turned into a plain read, it is a block like any other. */
export function holdsRowChanges({ sql, rowChanges }: RowChangesHolder): boolean {
  return rowChanges !== undefined && mayModifyDatabase(sql);
}

/** Whether the SQL is the one Graft wrote: each statement then changes
 *  exactly one row, which can be checked. */
export function isAsWritten({ sql, rowChanges }: RowChangesHolder): boolean {
  return rowChanges?.sqlFingerprint === fingerprintSql(sql) && isTransactionScript(sql);
}

/** `ranSql` holds every statement of `sql`: a selection may only leave out
 *  comments and spaces around them. */
export function hasEveryStatement(ranSql: string, sql: string): boolean {
  const statementsOf = (text: string) => splitStatements(text).join(";");
  return ranSql === sql || statementsOf(ranSql) === statementsOf(sql);
}

/** The script cut after each `;`. Put end to end, the pieces are the script
 *  itself: an error's position in them is its position in the block. */
export function cutAfterStatements(sql: string): string[] {
  const ends = tokenizeSql(sql)
    .filter((token) => token.kind === "punctuation" && token.value === ";")
    .map((token) => token.to);
  const lastEnd = ends.length - 1;
  return ends.map((end, index) => sql.slice(index === 0 ? 0 : ends[index - 1], index === lastEnd ? undefined : end));
}
