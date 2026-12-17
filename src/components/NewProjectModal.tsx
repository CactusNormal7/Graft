import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Database, FolderOpen, Sparkles } from "lucide-react";
import { hasPassword } from "../database";
import {
  ENGINE_LABEL,
  blankServerConnection,
  detachCredentialIfRetargeted,
  findMissingServerField,
  type DbEngine,
  type ServerConnection,
} from "../domain/connections";
import { pickDirectory, pickSqliteFile } from "../native";
import type { NewProjectDatabase } from "../store/slices/projectSlice";
import { useGraftStore } from "../store/useGraftStore";
import { SavedConnectionPicker } from "./SavedConnectionPicker";
import { ServerConnectionForm } from "./ServerConnectionForm";
import { Modal } from "./ui/Modal";

const ENGINES = Object.keys(ENGINE_LABEL) as DbEngine[];

type DatabaseChoice = "new" | "existing";

/** Create a project: name, folder, database (new or existing), starter canvas. */
export function NewProjectModal({ onClose }: { onClose: () => void }) {
  const createProject = useGraftStore((s) => s.createProject);
  const notify = useGraftStore((s) => s.notify);

  const [name, setName] = useState("my-database");
  const [directory, setDirectory] = useState("");
  const [engine, setEngine] = useState<DbEngine>("sqlite");
  const [databaseChoice, setDatabaseChoice] = useState<DatabaseChoice>("new");
  const [existingDbFile, setExistingDbFile] = useState("");
  const [server, setServer] = useState<ServerConnection>(() => blankServerConnection("postgres"));
  const [password, setPassword] = useState("");
  const [pickedConnection, setPickedConnection] = useState<ServerConnection | null>(null);
  const [hasSavedPassword, setHasSavedPassword] = useState(false);
  const [withSampleCanvas, setWithSampleCanvas] = useState(true);
  const [isCreating, setCreating] = useState(false);

  useEffect(() => {
    invoke<string>("default_project_dir")
      .then(setDirectory)
      .catch((error) => notify("error", "Could not find a default project folder.", String(error)));
  }, [notify]);

  const trimmedName = name.trim();
  const isServer = engine !== "sqlite";
  const isUsingExisting = databaseChoice === "existing";
  const isDatabaseReady = isServer
    ? findMissingServerField(server) === null
    : !isUsingExisting || existingDbFile.length > 0;
  const canCreate = trimmedName.length > 0 && directory.length > 0 && isDatabaseReady && !isCreating;

  const chooseEngine = (next: DbEngine) => {
    setEngine(next);
    if (next !== "sqlite") {
      setServer((current) => ({
        ...blankServerConnection(next),
        ...pickTypedFields(current),
      }));
    }
    // A server database usually holds real data: don't add sample tables to it.
    setWithSampleCanvas(next === "sqlite" && !isUsingExisting);
  };

  const pickSavedConnection = (connection: ServerConnection) => {
    setEngine(connection.engine);
    setServer(connection);
    setPickedConnection(connection);
    setPassword("");
    setHasSavedPassword(false);
    // A database that already served a project has its own tables.
    setWithSampleCanvas(false);
    if (!connection.credentialId) return;
    hasPassword(connection.credentialId)
      .then(setHasSavedPassword)
      .catch((error) => notify("error", "Could not read the keychain.", String(error)));
  };

  const editServer = (edited: ServerConnection) => {
    const next = detachCredentialIfRetargeted(edited, pickedConnection);
    if (!next.credentialId) setHasSavedPassword(false);
    setServer(next);
  };

  const chooseExistingFile = async () => {
    const file = await pickSqliteFile();
    if (!file) return;
    setExistingDbFile(file);
    setDatabaseChoice("existing");
    // An existing database usually has its own schema: don't add sample tables.
    setWithSampleCanvas(false);
  };

  const submit = async () => {
    if (!canCreate) return;
    setCreating(true);
    try {
      const database: NewProjectDatabase = isServer
        ? {
            engine: "server",
            server: {
              ...server,
              host: server.host.trim(),
              database: server.database.trim(),
            },
            // An untouched password field keeps the saved password.
            password: password || (hasSavedPassword ? null : ""),
          }
        : {
            engine: "sqlite",
            existingFile: isUsingExisting ? existingDbFile : null,
          };
      const isCreated = await createProject({
        name: trimmedName,
        directory,
        database,
        withSampleCanvas,
      });
      if (isCreated) onClose();
    } catch (error) {
      notify("error", "Could not create the project.", String(error));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      title="New project"
      subtitle="A project is a canvas of SQL blocks bound to one database."
      onClose={onClose}
      width="wide"
      footer={
        <>
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button button--primary" disabled={!canCreate} onClick={() => void submit()}>
            {isCreating ? "Creating…" : "Create project"}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">Name</span>
        <input
          className="input"
          value={name}
          autoFocus
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && void submit()}
        />
      </label>

      <div className="field">
        <span className="field__label">Folder</span>
        <div className="input-with-button">
          <input className="input" value={directory} onChange={(event) => setDirectory(event.target.value)} />
          <button
            className="button"
            onClick={async () => {
              const picked = await pickDirectory();
              if (picked) setDirectory(picked);
            }}
          >
            <FolderOpen size={14} /> Browse
          </button>
        </div>
        {trimmedName && directory && <span className="field__hint">Saved as {trimmedName}.graft in this folder.</span>}
      </div>

      <div className="field">
        <span className="field__label">Engine</span>
        <div className="segmented segmented--large">
          {ENGINES.map((option) => (
            <button
              key={option}
              className={`segmented__option${option === engine ? " is-active" : ""}`}
              onClick={() => chooseEngine(option)}
            >
              {ENGINE_LABEL[option]}
            </button>
          ))}
        </div>
      </div>

      <SavedConnectionPicker current={isServer ? server : null} onPick={pickSavedConnection} />

      {isServer ? (
        <ServerConnectionForm
          connection={server}
          onChange={editServer}
          password={password}
          onPasswordChange={setPassword}
          hasSavedPassword={hasSavedPassword}
        />
      ) : (
        <div className="field">
          <span className="field__label">Database</span>
          <div className="choice-cards">
            <button
              className={`choice-card${databaseChoice === "new" ? " is-active" : ""}`}
              onClick={() => setDatabaseChoice("new")}
            >
              <Sparkles size={16} />
              <span className="choice-card__title">Create a new database</span>
              <span className="choice-card__text">{trimmedName || "name"}.db, next to the project file</span>
            </button>
            <button
              className={`choice-card${isUsingExisting ? " is-active" : ""}`}
              onClick={() => (existingDbFile ? setDatabaseChoice("existing") : void chooseExistingFile())}
            >
              <Database size={16} />
              <span className="choice-card__title">Use an existing file</span>
              <span className="choice-card__text">{existingDbFile || "Pick a .db / .sqlite file…"}</span>
            </button>
          </div>
        </div>
      )}

      <label className="checkbox">
        <input
          type="checkbox"
          checked={withSampleCanvas}
          onChange={(event) => setWithSampleCanvas(event.target.checked)}
        />
        <span>
          Start with a sample canvas
          <span className="field__hint">
            Three linked blocks (create tables → seed → report) to see how chains run.
            {isServer && " They create two small tables in this database when you run them."}
          </span>
        </span>
      </label>
    </Modal>
  );
}

/** Keep what the user already typed when switching between server engines;
 *  the port follows the engine unless it was changed by hand. */
function pickTypedFields(server: ServerConnection): Partial<ServerConnection> {
  const isDefaultPort = server.port === blankServerConnection(server.engine).port;
  return {
    host: server.host,
    database: server.database,
    sslMode: server.sslMode,
    ...(isDefaultPort ? {} : { port: server.port }),
  };
}
