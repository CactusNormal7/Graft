/** The context menus of a result's cells and rows. */
import type { MenuAction } from "../../components/ui/ContextMenu";
import type { DbEngine } from "../../domain/connections";
import { rowAsJson, type Cell } from "../../domain/resultShape";
import { duplicatedCells, rowKeyCondition, selectRowSql, type RowTargetResult } from "../../domain/rowSql";
import { sessionIdColumns, sessionIdOf, stopSessionSql } from "../../domain/sessionControl";
import { quoteIdent, quoteTableName, sqlEquals, sqlLiteral } from "../../domain/sqlFormat";
import { copyToClipboard as copy } from "./clipboard";
import type { CellPlace, GridRow } from "./ResultGrid";
import type { RowEditing } from "./useRowEditing";
import { valueLabel } from "./valueLabel";

/** What the menu actions need beyond the clicked cell or row. */
export interface MenuContext {
  columns: string[];
  /** Dialect of the project database, for the SQL the actions generate. */
  dialect: DbEngine;
  /** Table the result's rows can be written back to (or why not). */
  target: RowTargetResult;
  /** Null when the rows can't be edited. */
  editing: RowEditing | null;
  /** Open generated SQL in a new block. */
  openSql: (title: string, sql: string) => void;
  /** Show the whole value in a dialog. */
  viewCell: (column: string, value: Cell) => void;
  /** Show the row as a record, a line per column. */
  viewRow: (position: number) => void;
}

const PENDING_HINT = "Waits with the other changes until you run their SQL";
const MAX_LABEL_LENGTH = 24;

function shortened(text: string): string {
  return text.length > MAX_LABEL_LENGTH ? `${text.slice(0, MAX_LABEL_LENGTH)}…` : text;
}

function rowAsInsert(row: Cell[], columns: string[], table: string, dialect: DbEngine): string {
  const cols = columns.map((column) => quoteIdent(column, dialect)).join(", ");
  const vals = row.map((value) => sqlLiteral(value, dialect)).join(", ");
  return `INSERT INTO ${table} (${cols}) VALUES (${vals});`;
}

/** Quoted target table name, or a placeholder to fill in by hand. */
function tableOrPlaceholder({ target, dialect }: MenuContext): string {
  return target.ok ? quoteTableName(target.target.table, dialect) : "«table»";
}

/** An action on an editable row, greyed out with the reason otherwise. */
function editAction(
  context: MenuContext,
  label: string,
  run: (editing: RowEditing) => void,
  options: { danger?: boolean; disabledReason?: string } = {},
): MenuAction {
  const { danger, disabledReason } = options;
  const { editing, target } = context;
  if (!editing) return { label, danger, disabled: true, hint: target.ok ? undefined : target.reason };
  if (disabledReason) return { label, danger, disabled: true, hint: disabledReason };
  return { label, danger, hint: PENDING_HINT, onClick: () => run(editing) };
}

const DELETED_ROW = "This row is to be deleted: keep it first.";

function cellEditActions({ row, columnIndex }: CellPlace, context: MenuContext): MenuAction[] {
  const value = row.values[columnIndex];
  const isAddedRow = row.original === null;
  const deletedReason = row.isDeleted ? DELETED_ROW : undefined;
  const isReverted = !(columnIndex in row.changes);
  const revertLabel = isAddedRow
    ? "Leave it to the database"
    : `Back to ${shortened(valueLabel(row.original![columnIndex]))}`;
  return [
    editAction(context, "Edit value", (editing) => editing.startEditing(row.key, columnIndex), {
      disabledReason: deletedReason,
    }),
    editAction(context, "Set NULL", (editing) => editing.setValue(row.key, columnIndex, null), {
      disabledReason: deletedReason ?? (value === null ? "The value is already NULL." : undefined),
    }),
    editAction(context, "Set empty text", (editing) => editing.setValue(row.key, columnIndex, ""), {
      disabledReason: deletedReason ?? (value === "" ? "The value is already empty." : undefined),
    }),
    ...(isReverted ? [] : [editAction(context, revertLabel, (editing) => editing.revertCell(row.key, columnIndex))]),
  ];
}

function rowEditActions(row: GridRow, context: MenuContext): MenuAction[] {
  if (row.original === null) {
    return [editAction(context, "Remove new row", (editing) => editing.deleteRow(row.key), { danger: true })];
  }
  const values = row.values as Cell[];
  const hasChanges = Object.keys(row.changes).length > 0;
  return [
    editAction(context, "Duplicate row", (editing) => editing.addRow(duplicatedCells(editing.target, values))),
    ...(hasChanges && !row.isDeleted
      ? [editAction(context, "Undo this row's changes", (editing) => editing.revertRow(row.key))]
      : []),
    row.isDeleted
      ? editAction(context, "Keep row", (editing) => editing.restoreRow(row.key))
      : editAction(context, "Delete row", (editing) => editing.deleteRow(row.key), { danger: true }),
  ];
}

/** Open the row on its own, found by the key the database knows. */
function openRowAction(original: Cell[], context: MenuContext): MenuAction {
  const label = "Open row in new block";
  const { target, columns } = context;
  if (!target.ok) return { label, disabled: true, hint: target.reason };
  const { target: rowTarget } = target;
  return {
    label,
    onClick: () => context.openSql(`Row — ${rowTarget.table}`, selectRowSql(rowTarget, original, columns)),
  };
}

export function cellMenu(place: CellPlace, context: MenuContext): MenuAction[] {
  const { row, columnIndex } = place;
  const editActions = cellEditActions(place, context);
  if (row.original === null) return [...editActions, { separator: true }, ...rowEditActions(row, context)];

  const { columns, dialect, target } = context;
  const values = row.values as Cell[];
  const value = values[columnIndex];
  const column = columns[columnIndex];
  const table = tableOrPlaceholder(context);
  const keyWhere = target.ok ? rowKeyCondition(target.target, row.original, columns) : "«pk» = «id»";
  return [
    ...editActions,
    { separator: true },
    ...rowEditActions(row, context),
    { separator: true },
    {
      label: "View value…",
      hint: "The whole value; JSON is pretty-printed",
      onClick: () => context.viewCell(column, value),
    },
    { label: "View row as record…", hint: "One line per column", onClick: () => context.viewRow(row.position!) },
    openRowAction(row.original, context),
    { separator: true },
    { label: "Copy value", onClick: () => copy(String(value)), disabled: value === null },
    { label: "Copy column name", onClick: () => copy(column) },
    { label: "Copy as JSON", onClick: () => copy(JSON.stringify(value)) },
    { label: "Copy WHERE clause", onClick: () => copy(sqlEquals(column, value, dialect)) },
    {
      label: "Copy SELECT filter",
      onClick: () => copy(`SELECT * FROM ${table} WHERE ${sqlEquals(column, value, dialect)};`),
    },
    {
      label: "Copy UPDATE template",
      onClick: () =>
        copy(`UPDATE ${table} SET ${quoteIdent(column, dialect)} = ${sqlLiteral(value, dialect)} WHERE ${keyWhere};`),
    },
    { label: "Copy row as JSON", onClick: () => copy(rowAsJson(values, columns)) },
    { label: "Copy row as INSERT", onClick: () => copy(rowAsInsert(values, columns, table, dialect)) },
  ];
}

/** One "stop session" entry per session id the row holds (running queries,
 *  blocked sessions…), opening the statement in a block to review. */
function stopSessionActions(row: Cell[], { columns, dialect, openSql }: MenuContext): MenuAction[] {
  return sessionIdColumns(columns, dialect).flatMap(({ name, index }) => {
    const sessionId = sessionIdOf(row[index]);
    if (sessionId === null) return [];
    return [
      {
        label: `Stop session ${sessionId} (${name}) → new block`,
        hint: "Cancels its running statement; ending the whole session is left commented out",
        danger: true,
        onClick: () => openSql(`Stop session ${sessionId}`, stopSessionSql(sessionId, dialect)),
      },
    ];
  });
}

export function rowMenu(row: GridRow, context: MenuContext): MenuAction[] {
  if (row.original === null) return rowEditActions(row, context);
  const { columns, dialect } = context;
  const values = row.values as Cell[];
  const sessionActions = stopSessionActions(row.original, context);
  return [
    ...rowEditActions(row, context),
    { separator: true },
    { label: "View row as record…", hint: "One line per column", onClick: () => context.viewRow(row.position!) },
    openRowAction(row.original, context),
    { separator: true },
    { label: "Copy row as JSON", onClick: () => copy(rowAsJson(values, columns)) },
    {
      label: "Copy row as INSERT",
      onClick: () => copy(rowAsInsert(values, columns, tableOrPlaceholder(context), dialect)),
    },
    {
      label: "Copy row as TSV",
      onClick: () => copy(values.map((value) => (value === null ? "" : String(value))).join("\t")),
    },
    ...(sessionActions.length > 0 ? [{ separator: true as const }, ...sessionActions] : []),
  ];
}
