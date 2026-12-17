import { RotateCcw } from "lucide-react";
import { Modal } from "../../components/ui/Modal";
import { summarizeRun, type RunRecord } from "../../domain/runHistory";

interface RunHistoryModalProps {
  blockTitle: string;
  currentSql: string;
  history: RunRecord[];
  onRestore: (sql: string) => void;
  onClose: () => void;
}

const TIME_FORMAT: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", second: "2-digit" };

/** The block's runs of this session, newest first, with the SQL each one ran. */
export function RunHistoryModal({ blockTitle, currentSql, history, onRestore, onClose }: RunHistoryModalProps) {
  return (
    <Modal title="Run history" subtitle={`${blockTitle} · this session only`} onClose={onClose} width="wide">
      <ol className="run-history">
        {history.map((record, index) => (
          <li key={`${record.ranAt}-${index}`} className={`run-history__entry is-${record.status}`}>
            <div className="run-history__header">
              <span className={`status-dot status-dot--${record.status}`} />
              <time dateTime={record.ranAt}>{new Date(record.ranAt).toLocaleTimeString([], TIME_FORMAT)}</time>
              <span className="run-history__summary">{summarizeRun(record)}</span>
              {record.isSelection && <span className="run-history__badge">selection</span>}
              {/* Restoring a selection would replace the whole block with a fragment. */}
              {!record.isSelection && record.sql !== currentSql && (
                <button
                  className="button button--ghost run-history__restore"
                  title="Put this SQL back in the block"
                  onClick={() => onRestore(record.sql)}
                >
                  <RotateCcw size={13} /> Restore SQL
                </button>
              )}
            </div>
            <pre className="run-history__sql">{record.sql}</pre>
            {record.error && <p className="run-history__error">{record.error}</p>}
          </li>
        ))}
      </ol>
    </Modal>
  );
}
