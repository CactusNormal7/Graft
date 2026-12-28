import { FileCode2, Lock, Plus } from "lucide-react";
import { countRowEdits, describeRowEdits, plural, type RowEdits } from "../../domain/rowEdits";
import type { RowTargetResult } from "../../domain/rowSql";

interface RowEditBarProps {
  target: RowTargetResult;
  edits: RowEdits;
  /** Absent outside the table view, where there is no row to add. */
  onAddRow?: () => void;
  onDiscardAll: () => void;
  onReview: () => void;
}

const ICON_SIZE = 12;

/** Under a result: whether its rows can be edited, the changes pending on
 *  them, and what to do with those. */
export function RowEditBar({ target, edits, onAddRow, onDiscardAll, onReview }: RowEditBarProps) {
  const { total } = countRowEdits(edits);
  const details = describeRowEdits(edits);
  const isInReview = edits.review !== undefined;
  return (
    <div className={`row-edit-bar nodrag${total > 0 ? " has-changes" : ""}`}>
      {onAddRow && target.ok && (
        <button className="chip-button" onClick={onAddRow}>
          <Plus size={ICON_SIZE} /> Add row
        </button>
      )}
      {total > 0 && (
        <>
          <span className="row-edit-bar__count" title={details}>
            {plural(total, "pending change")}
          </span>
          <span className="row-edit-bar__details" title={details}>
            {details}
          </span>
          <button className="chip-button" onClick={onDiscardAll}>
            Discard all
          </button>
          <button
            className="chip-button is-primary"
            disabled={!target.ok}
            title={
              target.ok
                ? "One transaction in a new block. The database changes only when you run it."
                : target.reason
            }
            onClick={onReview}
          >
            <FileCode2 size={ICON_SIZE} /> {isInReview ? "Show SQL" : "Review SQL"}
          </button>
        </>
      )}
      {total === 0 && target.ok && <span className="row-edit-bar__details">Double-click a cell to edit it</span>}
      {!target.ok && (
        <span className="row-edit-bar__details" title={target.reason}>
          <Lock size={ICON_SIZE} /> Read-only: {target.reason}
        </span>
      )}
    </div>
  );
}
