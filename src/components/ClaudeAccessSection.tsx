import { useEffect } from "react";
import { describeConnection } from "../domain/connections";
import { databaseChoices } from "../domain/projectDatabases";
import { isProductionConnection } from "../store/savedConnections";
import { useGraftStore } from "../store/useGraftStore";

/** Project settings: the switch that lets Claude change the project's databases. */
export function ClaudeAccessSection() {
  const connection = useGraftStore((s) => s.connection);
  const addedDatabases = useGraftStore((s) => s.addedDatabases);
  const savedConnections = useGraftStore((s) => s.savedConnections);
  const { isAllowed, covered } = useGraftStore((s) => s.claudeWriteAccess);
  const actions = useGraftStore.getState;
  const choices = databaseChoices(connection, addedDatabases);
  const hasNewDatabase = isAllowed && covered.includes(false);

  useEffect(() => {
    void actions().refreshClaudeAccess();
  }, [actions, connection, addedDatabases]);

  return (
    <div className="field">
      <span className="field__label">Claude</span>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={isAllowed}
          disabled={!isAllowed && choices.length === 0}
          onChange={(event) => void actions().setClaudeWrites(event.target.checked)}
        />
        <span>
          Let Claude change this project's databases
          <span className="field__hint">
            Off, Claude (through graft-mcp) only reads them. On, it can add, change and delete rows and tables; each
            write is recorded as a block on the canvas. Kept on this computer, never in the project file.
          </span>
        </span>
      </label>
      {isAllowed && (
        <ul className="claude-databases">
          {choices.map((choice, index) => (
            <DatabaseAccess
              key={choice.id ?? "main"}
              name={choice.name}
              location={describeConnection(choice.connection)}
              isProduction={isProductionConnection(savedConnections, choice.connection)}
              isCovered={covered[index] !== false}
            />
          ))}
        </ul>
      )}
      {hasNewDatabase && (
        <div className="field__actions">
          <button className="button" onClick={() => void actions().setClaudeWrites(true)}>
            Include every database
          </button>
        </div>
      )}
    </div>
  );
}

interface DatabaseAccessProps {
  name: string;
  location: string;
  isProduction: boolean;
  /** False when the project file came to name it after the switch was turned on. */
  isCovered: boolean;
}

function DatabaseAccess({ name, location, isProduction, isCovered }: DatabaseAccessProps) {
  return (
    <li className="claude-databases__item">
      <strong>{name}</strong>
      <span className="text-muted">{location}</span>
      {isProduction ? (
        <span className="production-badge" title="Claude never changes a server marked as production">
          production: read only
        </span>
      ) : isCovered ? (
        <span className="claude-badge">Claude can write</span>
      ) : (
        <span
          className="text-muted"
          title="The project file came to name this database after you turned the option on"
        >
          not included: read only
        </span>
      )}
    </li>
  );
}
