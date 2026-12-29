import { useRef, useState } from "react";
import { Pencil, Server, ShieldAlert, X } from "lucide-react";
import {
  ENGINE_LABEL,
  describeConnection,
  isSameServerTarget,
  type ServerConnection,
  type ServerEngine,
} from "../domain/connections";
import type { SavedConnection } from "../store/savedConnections";
import { useGraftStore } from "../store/useGraftStore";

interface SavedConnectionPickerProps {
  /** The connection being edited, highlighted when it matches an entry. */
  current: ServerConnection | null;
  onPick: (connection: ServerConnection) => void;
  /** Only offer connections of this engine. */
  engine?: ServerEngine;
}

/** One-click reuse of a server connection that already worked in a project.
 *  Renders nothing until one has. */
export function SavedConnectionPicker({ current, onPick, engine }: SavedConnectionPickerProps) {
  const savedConnections = useGraftStore((s) => s.savedConnections);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const offered = engine ? savedConnections.filter((saved) => saved.connection.engine === engine) : savedConnections;
  if (offered.length === 0) return null;

  return (
    <div className="field">
      <span className="field__label">Saved connections</span>
      <div className="saved-connections">
        {offered.map((saved) => (
          <SavedConnectionRow
            key={saved.id}
            saved={saved}
            isCurrent={current !== null && isSameServerTarget(saved.connection, current)}
            isRenaming={renamingId === saved.id}
            onPick={() => onPick(saved.connection)}
            onStartRenaming={() => setRenamingId(saved.id)}
            onStopRenaming={() => setRenamingId(null)}
          />
        ))}
      </div>
    </div>
  );
}

interface SavedConnectionRowProps {
  saved: SavedConnection;
  isCurrent: boolean;
  isRenaming: boolean;
  onPick: () => void;
  onStartRenaming: () => void;
  onStopRenaming: () => void;
}

function SavedConnectionRow({
  saved,
  isCurrent,
  isRenaming,
  onPick,
  onStartRenaming,
  onStopRenaming,
}: SavedConnectionRowProps) {
  const actions = useGraftStore.getState;
  const title = saved.name ?? ENGINE_LABEL[saved.connection.engine];

  return (
    <div className={`saved-connection${isCurrent ? " is-active" : ""}`}>
      {isRenaming ? (
        <ConnectionNameInput
          initialName={saved.name ?? ""}
          onSubmit={(name) => {
            actions().renameSavedConnection(saved.id, name);
            onStopRenaming();
          }}
          onCancel={onStopRenaming}
        />
      ) : (
        <button type="button" className="saved-connection__pick" onClick={onPick}>
          <Server size={14} />
          <span className="saved-connection__engine">{title}</span>
          <span className="saved-connection__label">{describeConnection(saved.connection)}</span>
          {saved.isProduction && <span className="production-badge">production</span>}
        </button>
      )}
      <button
        type="button"
        className={`icon-button${saved.isProduction ? " is-production" : ""}`}
        title={saved.isProduction ? "Unmark as production" : "Mark as production: changes ask for confirmation, and Claude can't make any"}
        aria-pressed={saved.isProduction === true}
        onClick={() => void actions().setSavedConnectionProduction(saved.id, !saved.isProduction)}
      >
        <ShieldAlert size={14} />
      </button>
      <button type="button" className="icon-button" title="Name this connection" onClick={onStartRenaming}>
        <Pencil size={14} />
      </button>
      <button
        type="button"
        className="icon-button is-danger"
        title="Forget this connection (its projects keep working)"
        onClick={() => void actions().forgetSavedConnection(saved.id)}
      >
        <X size={14} />
      </button>
    </div>
  );
}

interface ConnectionNameInputProps {
  initialName: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}

/** Enter or leaving the field saves; Escape cancels without closing the dialog. */
function ConnectionNameInput({ initialName, onSubmit, onCancel }: ConnectionNameInputProps) {
  const [name, setName] = useState(initialName);
  // Removing a focused input can fire blur: a cancelled edit must not save.
  const isCancelledRef = useRef(false);

  return (
    <input
      autoFocus
      className="input saved-connection__name-input"
      placeholder="Production, Staging…"
      value={name}
      onChange={(event) => setName(event.target.value)}
      onBlur={() => {
        if (!isCancelledRef.current) onSubmit(name);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onSubmit(name);
        }
        if (event.key === "Escape") {
          event.stopPropagation();
          isCancelledRef.current = true;
          onCancel();
        }
      }}
    />
  );
}
