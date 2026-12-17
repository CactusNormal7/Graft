import { Server, X } from "lucide-react";
import {
  ENGINE_LABEL,
  describeConnection,
  isSameServerTarget,
  type ServerConnection,
  type ServerEngine,
} from "../domain/connections";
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
  const forgetSavedConnection = useGraftStore((s) => s.forgetSavedConnection);
  const offered = engine ? savedConnections.filter((saved) => saved.connection.engine === engine) : savedConnections;
  if (offered.length === 0) return null;

  return (
    <div className="field">
      <span className="field__label">Saved connections</span>
      <div className="saved-connections">
        {offered.map((saved) => {
          const isCurrent = current !== null && isSameServerTarget(saved.connection, current);
          return (
            <div key={saved.id} className={`saved-connection${isCurrent ? " is-active" : ""}`}>
              <button type="button" className="saved-connection__pick" onClick={() => onPick(saved.connection)}>
                <Server size={14} />
                <span className="saved-connection__engine">{ENGINE_LABEL[saved.connection.engine]}</span>
                <span className="saved-connection__label">{describeConnection(saved.connection)}</span>
              </button>
              <button
                type="button"
                className="icon-button is-danger"
                title="Forget this connection (its projects keep working)"
                onClick={() => forgetSavedConnection(saved.id)}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
