import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Modal } from "../../components/ui/Modal";
import { viewCellValue } from "../../domain/cellValueView";
import type { QueryResult } from "../../types";
import { copyToClipboard } from "./clipboard";
import { rowAsJson } from "../../domain/resultShape";

type Cell = QueryResult["rows"][number][number];

interface RowRecordModalProps {
  columns: string[];
  /** The rows as the table shows them (sorted, filtered). */
  rows: Cell[][];
  initialIndex: number;
  onClose: () => void;
}

/** One row as a record: a line per column, so a wide row reads top to
 *  bottom. Previous / Next walk the rows the table shows. */
export function RowRecordModal({ columns, rows, initialIndex, onClose }: RowRecordModalProps) {
  const [index, setIndex] = useState(initialIndex);
  const row = rows[index];
  if (!row) return null;

  return (
    <Modal
      title={`Row ${index + 1} of ${rows.length}`}
      subtitle={`${columns.length} columns`}
      width="wide"
      onClose={onClose}
      footer={
        <>
          <button className="button" disabled={index === 0} onClick={() => setIndex(index - 1)}>
            <ChevronLeft size={14} /> Previous
          </button>
          <button className="button" disabled={index === rows.length - 1} onClick={() => setIndex(index + 1)}>
            Next <ChevronRight size={14} />
          </button>
          <span className="modal__footer-spacer" />
          <button className="button" onClick={() => copyToClipboard(rowAsJson(row, columns))}>
            Copy as JSON
          </button>
          <button className="button button--primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <dl className="row-record">
        {columns.map((column, columnIndex) => {
          const value = row[columnIndex];
          return (
            <div key={`${column}-${columnIndex}`} className="row-record__field">
              <dt className="row-record__column">{column}</dt>
              <dd className={`row-record__value${value === null ? " is-null" : ""}`}>{viewCellValue(value).text}</dd>
            </div>
          );
        })}
      </dl>
    </Modal>
  );
}
