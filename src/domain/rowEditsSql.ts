/**
 * The pending changes of a result as one script to review: a transaction with
 * one statement per row. The statements are ordered so that none trips over
 * another of the same script when an order without conflict exists.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { Cell } from "./resultShape";
import {
  countRowEdits,
  describeRowEdits,
  editedRow,
  updatedRowIndexes,
  type AddedRow,
  type CellValues,
  type RowEdits,
} from "./rowEdits";
import { rowKeyCondition, type RowTarget } from "./rowSql";
import { insertSql, quoteIdent, quoteTableName, sqlLiteral } from "./sqlFormat";

/** What a review block is left with when its changes are all undone. */
export const NO_CHANGES_SQL = "-- No pending changes left: nothing to run.\n";

/** One statement and the row as it was and will be: null before it exists,
 *  or once it is gone. */
interface RowStatement {
  sql: string;
  before: CellValues | null;
  after: CellValues | null;
}

export function rowEditsSql(target: RowTarget, columns: string[], rows: Cell[][], edits: RowEdits): string {
  if (countRowEdits(edits).total === 0) return NO_CHANGES_SQL;
  const statements = orderedWithoutConflicts(rowStatements(target, columns, rows, edits), target);
  // A line break in a table's name would end the comment.
  const tableName = target.table.replace(/\s+/g, " ");
  return [
    `-- ${tableName}: ${describeRowEdits(edits)}.`,
    "-- If one statement fails, none is applied.",
    "BEGIN;",
    ...statements.map((statement) => statement.sql),
    "COMMIT;",
    "",
  ].join("\n");
}

/** Deletions first, additions last: the order that suits most changes. */
function rowStatements(target: RowTarget, columns: string[], rows: Cell[][], edits: RowEdits): RowStatement[] {
  const deletions = edits.deletedRowIndexes.map((rowIndex) => ({
    sql: deleteSql(target, columns, rows[rowIndex]),
    before: { ...rows[rowIndex] },
    after: null,
  }));
  const updates = updatedRowIndexes(edits).map((rowIndex) => {
    const changes = edits.changedCells[rowIndex];
    return {
      sql: updateSql(target, columns, rows[rowIndex], changes),
      before: { ...rows[rowIndex] },
      after: { ...editedRow(rows[rowIndex], changes) },
    };
  });
  const additions = edits.addedRows.map((row) => ({
    sql: insertRowSql(target, columns, row),
    before: null,
    after: row.values,
  }));
  return [...deletions, ...updates, ...additions];
}

/** The key condition reads `row` as the database returned it, so changing
 *  the primary key itself still finds the row. */
function updateSql(target: RowTarget, columns: string[], row: Cell[], changes: CellValues): string {
  const assignments = Object.entries(changes).map(
    ([columnIndex, value]) =>
      `${quoteIdent(columns[Number(columnIndex)], target.dialect)} = ${sqlLiteral(value, target.dialect)}`,
  );
  return (
    `UPDATE ${quoteTableName(target.table, target.dialect)} SET ${assignments.join(", ")} ` +
    `WHERE ${rowKeyCondition(target, row, columns)};`
  );
}

function deleteSql(target: RowTarget, columns: string[], row: Cell[]): string {
  return `DELETE FROM ${quoteTableName(target.table, target.dialect)} WHERE ${rowKeyCondition(target, row, columns)};`;
}

/** Columns without a value are left out, so the database fills them. */
function insertRowSql(target: RowTarget, columns: string[], row: AddedRow): string {
  const valued = Object.entries(row.values);
  return insertSql(
    target.table,
    valued.map(([columnIndex]) => columns[Number(columnIndex)]),
    valued.map(([, value]) => sqlLiteral(value, target.dialect)),
    target.dialect,
  );
}

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

/** Keeps the given order except where one statement needs another to run
 *  first. Two rows swapping a unique value need each other: that conflict
 *  has no order, and the database will report it. */
function orderedWithoutConflicts(statements: RowStatement[], target: RowTarget): RowStatement[] {
  const waiting = [...statements];
  const ordered: RowStatement[] = [];
  while (waiting.length > 0) {
    const readyIndex = waiting.findIndex((statement) =>
      waiting.every((other) => other === statement || !mustRunBefore(other, statement, target)),
    );
    ordered.push(...waiting.splice(Math.max(readyIndex, 0), 1));
  }
  return ordered;
}

function mustRunBefore(first: RowStatement, second: RowStatement, target: RowTarget): boolean {
  const freesAKey = target.uniqueKeys.some(
    (key) => holds(second.after, key, first.before, key) && !holds(first.after, key, first.before, key),
  );
  if (freesAKey) return true;
  return target.selfReferences.some(({ columnIndex, referencedIndex }) => {
    const from = [columnIndex];
    const to = [referencedIndex];
    const leavesARemovedRow =
      holds(first.before, from, second.before, to) &&
      !holds(first.after, from, second.before, to) &&
      !holds(second.after, to, second.before, to);
    const createsAReferencedRow =
      holds(second.after, from, first.after, to) && !holds(first.before, to, first.after, to);
    return leavesARemovedRow || createsAReferencedRow;
  });
}

/** Whether `row` has in `indexes` the values `other` has in `otherIndexes`.
 *  NULL and values left to the database never collide. Compared as text: a
 *  key may be a number in the result and typed as text in an added row. */
function holds(
  row: CellValues | null,
  indexes: number[],
  other: CellValues | null,
  otherIndexes: number[],
): boolean {
  if (!row || !other) return false;
  return indexes.every((index, position) => {
    const value = row[index] ?? null;
    const otherValue = other[otherIndexes[position]] ?? null;
    return value !== null && otherValue !== null && String(value) === String(otherValue);
  });
}
