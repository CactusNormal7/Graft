import { useEffect } from "react";
import {
  addRow,
  deleteRow,
  restoreRow,
  revertCell,
  revertRowCells,
  setCell,
  type CellValues,
  type RowEdits,
  type RowKey,
} from "../../domain/rowEdits";
import { editedCellValue, isKeyColumn, type RowTarget } from "../../domain/rowSql";
import type { Cell } from "../../domain/resultShape";
import { useGraftStore } from "../../store/useGraftStore";
import type { EditorExit } from "./CellEditor";
import type { GridRow } from "./ResultGrid";

/** What the table can do to the rows of an editable result. */
export interface RowEditing {
  target: RowTarget;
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
  /** Add a row, with these values, and edit its first column to fill. */
  addRow: (values?: CellValues) => void;
}

/** Editing the rows shown by node `holderId`; null while `target` is null
 *  (the rows can't be written back). */
export function useRowEditing(holderId: string, edits: RowEdits, target: RowTarget | null): RowEditing | null {
  const { editRows, openCell, closeCell } = useGraftStore.getState();
  const cellBeingEdited = useGraftStore((s) => (s.cellBeingEdited?.holderId === holderId ? s.cellBeingEdited : null));
  // A table no longer shown has no field open.
  useEffect(() => () => closeCell(holderId), [closeCell, holderId]);
  if (!target) return null;

  const columnCount = target.columns.length;

  const leaveCell = (rowKey: RowKey, columnIndex: number, exit: EditorExit) => {
    const step = { next: 1, previous: -1, stay: 0 }[exit];
    const nextColumn = columnIndex + step;
    const hasNextColumn = step !== 0 && nextColumn >= 0 && nextColumn < columnCount;
    if (hasNextColumn) openCell({ holderId, rowKey, columnIndex: nextColumn });
    else closeCell(holderId);
  };

  const writeCell = (rowKey: RowKey, columnIndex: number, value: Cell, exit: EditorExit) => {
    editRows(holderId, (current, rows) => setCell(current, rowKey, columnIndex, value, rows));
    leaveCell(rowKey, columnIndex, exit);
  };

  const isEditing = (rowKey: RowKey, columnIndex: number) =>
    cellBeingEdited?.rowKey === rowKey && cellBeingEdited.columnIndex === columnIndex;

  return {
    target,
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
    addRow: (values) => {
      const withNewRow = addRow(edits, values);
      const newRow = withNewRow.addedRows[withNewRow.addedRows.length - 1];
      editRows(holderId, () => withNewRow);
      const firstToFill = target.columns.findIndex(
        (column, columnIndex) => !(column.generated || (target.generatedKey && isKeyColumn(target, columnIndex))),
      );
      openCell({ holderId, rowKey: newRow.id, columnIndex: Math.max(firstToFill, 0) });
    },
  };
}
