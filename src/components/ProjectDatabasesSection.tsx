import { useState } from "react";
import { Database, Eye, FolderOpen, Pencil, Plus, Server, Trash2 } from "lucide-react";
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

/** The databases added besides the main one: list, rename, retarget, explore, remove, add. */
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
  const [isEditingConnection, setEditingConnection] = useState(false);
  const actions = useGraftStore.getState;
  const EngineIcon = isServerConnection(database.connection) ? Server : Database;

  const commitName = () => {
    actions().renameDatabase(database.id, nameDraft);
    setNameDraft(actions().addedDatabases.find((candidate) => candidate.id === database.id)?.name ?? nameDraft);
  };

  const changeConnection = async (connection: DbConnection, password: string | null) => {
    if (await actions().changeDatabaseConnection(database.id, connection, password)) setEditingConnection(false);
  };

  return (
    <>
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
          className={`icon-button${isEditingConnection ? " is-active" : ""}`}
          title="Change its connection (its blocks follow it)"
          onClick={() => setEditingConnection(!isEditingConnection)}
        >
          <Pencil size={ICON_SIZE} />
        </button>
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
      {isEditingConnection && (
        <div className="added-database-form">
          <ConnectionChooser
            current={database.connection}
            serverApplyLabel="Save this connection"
            sqliteApplyLabel="Choose another SQLite file…"
            onApply={changeConnection}
            onCancel={() => setEditingConnection(false)}
          />
        </div>
      )}
    </>
  );
}

function AddDatabaseForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const actions = useGraftStore.getState;

  const add = async (connection: DbConnection, password: string | null) => {
    const id = await actions().addDatabase(name || defaultName(connection), connection, password);
    if (id) onDone();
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
      <ConnectionChooser
        current={null}
        serverApplyLabel="Add this database"
        sqliteApplyLabel="Add a SQLite file…"
        onApply={add}
        onCancel={onDone}
      />
    </div>
  );
}

interface ConnectionChooserProps {
  /** Where the database is now, if it exists: the form starts from it. */
  current: DbConnection | null;
  serverApplyLabel: string;
  sqliteApplyLabel: string;
  onApply: (connection: DbConnection, password: string | null) => Promise<void>;
  onCancel: () => void;
}

/** Pick an engine, then a SQLite file or a server connection. */
function ConnectionChooser({ current, serverApplyLabel, sqliteApplyLabel, onApply, onCancel }: ConnectionChooserProps) {
  const [engine, setEngine] = useState<DbEngine>(current?.engine ?? "postgres");

  const chooseSqliteFile = async () => {
    const path = await pickSqliteFile();
    if (path) await onApply({ engine: "sqlite", path }, null);
  };

  return (
    <>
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
          <button className="button button--primary" onClick={() => void chooseSqliteFile()}>
            <FolderOpen size={ICON_SIZE} /> {sqliteApplyLabel}
          </button>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      ) : (
        <>
          <ServerConnectionEditor
            key={engine}
            engine={engine}
            current={current}
            applyLabel={serverApplyLabel}
            onApply={onApply}
          />
          <div className="field__actions">
            <button className="button" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </>
      )}
    </>
  );
}

/** A name for a database left unnamed: its database or file name. */
function defaultName(connection: DbConnection): string {
  return isServerConnection(connection) ? connection.database : describeConnection(connection);
}
