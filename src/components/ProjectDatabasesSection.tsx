import { useState } from "react";
import { Database, Eye, FolderOpen, Plus, Server, Trash2 } from "lucide-react";
import {
  ENGINE_LABEL,
  describeConnection,
  isServerConnection,
  type DbConnection,
  type DbEngine,
} from "../domain/connections";
import type { ProjectDatabase } from "../domain/projectDatabases";
import { pickSqliteFile } from "../native";
import { useGraftStore } from "../store/useGraftStore";
import { ServerConnectionEditor } from "./ServerConnectionEditor";

const ENGINES = Object.keys(ENGINE_LABEL) as DbEngine[];
const ICON_SIZE = 14;

/** The databases added besides the main one: list, rename, explore, remove, add. */
export function ProjectDatabasesSection() {
  const addedDatabases = useGraftStore((s) => s.addedDatabases);
  const [isAdding, setAdding] = useState(false);

  return (
    <div className="field">
      <span className="field__label">Other databases</span>
      {addedDatabases.map((database) => (
        <AddedDatabaseRow key={database.id} database={database} />
      ))}
      <span className="field__hint">
        Each block runs on the database shown in its header; new blocks run on the one the explorer shows.
      </span>
      {isAdding ? (
        <AddDatabaseForm onDone={() => setAdding(false)} />
      ) : (
        <div className="field__actions">
          <button className="button" onClick={() => setAdding(true)}>
            <Plus size={ICON_SIZE} /> Add a database
          </button>
        </div>
      )}
    </div>
  );
}

function AddedDatabaseRow({ database }: { database: ProjectDatabase }) {
  const isExplored = useGraftStore((s) => s.activeDatabaseId === database.id);
  const [nameDraft, setNameDraft] = useState(database.name);
  const actions = useGraftStore.getState;
  const EngineIcon = isServerConnection(database.connection) ? Server : Database;

  const commitName = () => {
    actions().renameDatabase(database.id, nameDraft);
    setNameDraft(actions().addedDatabases.find((candidate) => candidate.id === database.id)?.name ?? nameDraft);
  };

  return (
    <div className="connection-card connection-card--compact">
      <div className="connection-card__icon">
        <EngineIcon size={16} />
      </div>
      <div className="connection-card__body">
        <input
          className="connection-card__name-input"
          aria-label="Database name"
          value={nameDraft}
          onChange={(event) => setNameDraft(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
        />
        <div className="connection-card__path">
          {ENGINE_LABEL[database.connection.engine]} · {describeConnection(database.connection)}
        </div>
      </div>
      <button
        className={`icon-button${isExplored ? " is-active" : ""}`}
        title={isExplored ? "Shown in the explorer" : "Show it in the explorer"}
        onClick={() => void actions().exploreDatabase(database.id)}
      >
        <Eye size={ICON_SIZE} />
      </button>
      <button
        className="icon-button"
        title="Remove it from the project (the database itself is left as it is)"
        onClick={() => void actions().removeDatabase(database.id)}
      >
        <Trash2 size={ICON_SIZE} />
      </button>
    </div>
  );
}

function AddDatabaseForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [engine, setEngine] = useState<DbEngine>("postgres");
  const actions = useGraftStore.getState;

  const add = async (connection: DbConnection, password: string | null) => {
    const id = await actions().addDatabase(name || defaultName(connection), connection, password);
    if (id) onDone();
  };

  const addSqliteFile = async () => {
    const path = await pickSqliteFile();
    if (path) await add({ engine: "sqlite", path }, null);
  };

  return (
    <div className="added-database-form">
      <label className="field">
        <span className="field__label">Name</span>
        <input
          className="input"
          placeholder="Reporting, Staging, Legacy…"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div className="segmented segmented--large">
        {ENGINES.map((option) => (
          <button
            key={option}
            className={`segmented__option${option === engine ? " is-active" : ""}`}
            onClick={() => setEngine(option)}
          >
            {ENGINE_LABEL[option]}
          </button>
        ))}
      </div>
      {engine === "sqlite" ? (
        <div className="field__actions">
          <button className="button button--primary" onClick={() => void addSqliteFile()}>
            <FolderOpen size={ICON_SIZE} /> Add a SQLite file…
          </button>
          <button className="button" onClick={onDone}>
            Cancel
          </button>
        </div>
      ) : (
        <>
          <ServerConnectionEditor
            key={engine}
            engine={engine}
            current={null}
            applyLabel="Add this database"
            onApply={add}
          />
          <div className="field__actions">
            <button className="button" onClick={onDone}>
              Cancel
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** A name for a database left unnamed: its database or file name. */
function defaultName(connection: DbConnection): string {
  return isServerConnection(connection) ? connection.database : describeConnection(connection);
}
