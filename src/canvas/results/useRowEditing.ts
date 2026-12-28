import { useEffect } from "react";
import {
  addRow,
  deleteRow,
  restoreRow,
  revertCell,
  revertRowCells,
  setCell,
  type RowEdits,
  type RowKey,
} from "../../domain/rowEdits";
import { NO_OPAQUE_COLUMNS, type OpaqueColumnsByRow } from "../../domain/opaqueCells";
import {
  OPAQUE_VALUE,
  columnRefusal,
  duplicatedCells,
  editedCellValue,
  isKeyColumn,
  rowRefusal,
  type RowTarget,
} from "../../domain/rowSql";
import type { Cell } from "../../domain/resultShape";
import { useGraftStore } from "../../store/useGraftStore";
import type { EditorExit } from "./CellEditor";
import type { GridRow } from "./ResultGrid";

/** What the table can do to the rows of an editable result. */
export interface RowEditing {
  target: RowTarget;
  /** Why this row can't be changed nor deleted; null when it can. */
  rowRefusalOf: (rowKey: RowKey) => string | null;
  /** Why this cell can't be changed; null when it can. */
  cellRefusalOf: (rowKey: RowKey, columnIndex: number) => string | null;
  isEditing: (rowKey: RowKey, columnIndex: number) => boolean;
  startEditing: (rowKey: RowKey, columnIndex: number) => void;
  /** Close the field, and open the one beside it when `exit` says so. */
  leaveCell: (rowKey: RowKey, columnIndex: number, exit: EditorExit) => void;
  submitText: (row: GridRow, columnIndex: number, text: string, exit: EditorExit) => void;
  setValue: (rowKey: RowKey, columnIndex: number, value: Cell) => void;
  revertCell: (rowKey: RowKey, columnIndex: number) => void;
  revertRow: (rowKey: RowKey) => void;
  deleteRow: (rowKey: RowKey) => void;
  restoreRow: (rowKey: RowKey) => void;
  /** Add an empty row, and edit its first column to fill. */
  addEmptyRow: () => void;
  /** Add a copy of a row of the result, as it is with its changes. */
  duplicateRow: (row: GridRow) => void;
}

interface EditedResult {
  /** The node showing the result. */
  holderId: string;
  rows: Cell[][];
  opaqueColumns: OpaqueColumnsByRow;
  edits: RowEdits;
  /** Null while the rows can't be written back. */
  target: RowTarget | null;
}

/** Editing a result's rows; null without a target. */
export function useRowEditing({ holderId, rows, opaqueColumns, edits, target }: EditedResult): RowEditing | null {
  const { editRows, openCell, closeCell } = useGraftStore.getState();
  const cellBeingEdited = useGraftStore((s) => (s.cellBeingEdited?.holderId === holderId ? s.cellBeingEdited : null));
  // A table no longer shown has no field open.
  useEffect(() => () => closeCell(holderId), [closeCell, holderId]);
  if (!target) return null;

  const columnCount = target.columns.length;

  const opaqueColumnsOf = (rowKey: RowKey) =>
    (typeof rowKey === "number" ? opaqueColumns.get(rowKey) : undefined) ?? NO_OPAQUE_COLUMNS;

  const rowRefusalOf = (rowKey: RowKey) =>
    typeof rowKey === "number" ? rowRefusal(target, rows[rowKey], opaqueColumnsOf(rowKey)) : null;

  const cellRefusalOf = (rowKey: RowKey, columnIndex: number) =>
    rowRefusalOf(rowKey) ??
    columnRefusal(target, columnIndex) ??
    (opaqueColumnsOf(rowKey).has(columnIndex) ? OPAQUE_VALUE : null);

  /** The closest cell that can be edited on one side of this one, if any. */
  const editableColumnBeside = (rowKey: RowKey, columnIndex: number, step: 1 | -1): number | undefined => {
    for (let beside = columnIndex + step; beside >= 0 && beside < columnCount; beside += step) {
      if (cellRefusalOf(rowKey, beside) === null) return beside;
    }
    return undefined;
  };

  const leaveCell = (rowKey: RowKey, columnIndex: number, exit: EditorExit) => {
    const beside = exit === "stay" ? undefined : editableColumnBeside(rowKey, columnIndex, exit === "next" ? 1 : -1);
    if (beside === undefined) closeCell(holderId);
    else openCell({ holderId, rowKey, columnIndex: beside });
  };

  /** Add the row `withNewRow` ends with, and edit its first column to fill. */
  const openNewRow = (withNewRow: RowEdits) => {
    const newRow = withNewRow.addedRows[withNewRow.addedRows.length - 1];
    editRows(holderId, () => withNewRow);
    const isFilledByDatabase = (columnIndex: number) =>
      target.columns[columnIndex].generated === true || (target.generatedKey && isKeyColumn(target, columnIndex));
    const isEditable = (columnIndex: number) => cellRefusalOf(newRow.id, columnIndex) === null;
    const editable = target.columns.map((_, columnIndex) => columnIndex).filter(isEditable);
    const firstToFill = editable.find((columnIndex) => !isFilledByDatabase(columnIndex)) ?? editable[0];
    if (firstToFill !== undefined) openCell({ holderId, rowKey: newRow.id, columnIndex: firstToFill });
  };

  const writeCell = (rowKey: RowKey, columnIndex: number, value: Cell, exit: EditorExit) => {
    editRows(holderId, (current, rows) => setCell(current, rowKey, columnIndex, value, rows));
    leaveCell(rowKey, columnIndex, exit);
  };

  const isEditing = (rowKey: RowKey, columnIndex: number) =>
    cellBeingEdited?.rowKey === rowKey && cellBeingEdited.columnIndex === columnIndex;

  return {
    target,
    rowRefusalOf,
    cellRefusalOf,
    isEditing,
    startEditing: (rowKey, columnIndex) => openCell({ holderId, rowKey, columnIndex }),
    leaveCell,
    submitText: (row, columnIndex, text, exit) => {
      const originalValue = row.original?.[columnIndex] ?? null;
      const value = editedCellValue(text, originalValue, target.columns[columnIndex].data_type);
      writeCell(row.key, columnIndex, value, exit);
    },
    setValue: (rowKey, columnIndex, value) => writeCell(rowKey, columnIndex, value, "stay"),
    revertCell: (rowKey, columnIndex) => {
      editRows(holderId, (current) => revertCell(current, rowKey, columnIndex));
      leaveCell(rowKey, columnIndex, "stay");
    },
    revertRow: (rowKey) => {
      if (typeof rowKey === "number") editRows(holderId, (current) => revertRowCells(current, rowKey));
    },
    deleteRow: (rowKey) => editRows(holderId, (current) => deleteRow(current, rowKey)),
    restoreRow: (rowKey) => {
      if (typeof rowKey === "number") editRows(holderId, (current) => restoreRow(current, rowKey));
    },
    addEmptyRow: () => openNewRow(addRow(edits)),
    duplicateRow: (row) => {
      const copy = duplicatedCells(target, row.values as Cell[], opaqueColumnsOf(row.key));
      openNewRow(addRow(edits, copy.values, copy.notCopiedColumns));
    },
  };
}
