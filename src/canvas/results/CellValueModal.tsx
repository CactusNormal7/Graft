import { useMemo } from "react";
import { Modal } from "../../components/ui/Modal";
import { viewCellValue } from "../../domain/cellValueView";
import { copyToClipboard } from "./clipboard";

interface CellValueModalProps {
  column: string;
  value: string | number | boolean | null;
  onClose: () => void;
}

/** One result cell in full: long text wrapped, JSON pretty-printed. */
export function CellValueModal({ column, value, onClose }: CellValueModalProps) {
  const view = useMemo(() => viewCellValue(value), [value]);
  const details = [`${view.length.toLocaleString()} characters`, view.isJson ? "JSON" : null];
  return (
    <Modal
      title={column}
      subtitle={details.filter((detail) => detail !== null).join(" · ")}
      width="wide"
      onClose={onClose}
      footer={
        <>
          <button className="button" onClick={onClose}>
            Close
          </button>
          <button
            className="button button--primary"
            disabled={value === null}
            onClick={() => copyToClipboard(view.text)}
          >
            Copy
          </button>
        </>
      }
    >
      <pre className={`cell-value-view${value === null ? " is-null" : ""}`}>{view.text}</pre>
    </Modal>
  );
}
