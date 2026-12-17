import { useEffect, useState } from "react";
import { Database, FolderOpen, RefreshCw, RotateCcw, Server, TriangleAlert } from "lucide-react";
import { hasPassword } from "../database";
import {
  ENGINE_LABEL,
  blankServerConnection,
  detachCredentialIfRetargeted,
  describeConnection,
  findMissingServerField,
  isServerConnection,
  type DbConnection,
  type DbEngine,
  type ServerConnection,
} from "../domain/connections";
import type { DbStatus } from "../store/slices/projectSlice";
import { useGraftStore } from "../store/useGraftStore";
import { SavedConnectionPicker } from "./SavedConnectionPicker";
import { ServerConnectionForm } from "./ServerConnectionForm";
import { Modal } from "./ui/Modal";

const ENGINES = Object.keys(ENGINE_LABEL) as DbEngine[];

/** Rename the project and see or change the database it works on. */
export function ProjectSettingsModal() {
  const isOpen = useGraftStore((s) => s.isProjectSettingsOpen);
  // Mounted only while open, so the fields start from the current values.
  return isOpen ? <ProjectSettingsDialog /> : null;
}

function ProjectSettingsDialog() {
  const projectName = useGraftStore((s) => s.projectName);
  const projectPath = useGraftStore((s) => s.projectPath);
  const connection = useGraftStore((s) => s.connection);
  const actions = useGraftStore.getState;
  const [nameDraft, setNameDraft] = useState(projectName ?? "");
  const [engine, setEngine] = useState<DbEngine>(connection?.engine ?? "sqlite");

  const close = () => {
    actions().renameProject(nameDraft);
    actions().setProjectSettingsOpen(false);
  };

  return (
    <Modal
      title="Project settings"
      subtitle={projectPath ?? undefined}
      onClose={close}
      width="wide"
      footer={
        <>
          <button className="button" onClick={() => void actions().closeProject()}>
            Close project
          </button>
          <span className="modal__footer-spacer" />
          <button className="button button--primary" onClick={close}>
            Done
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">Name</span>
        <input
          className="input"
          value={nameDraft}
          onChange={(event) => setNameDraft(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && close()}
        />
        <span className="field__hint">Shown in the recent projects. The file keeps its name on disk.</span>
      </label>

      <div className="field">
        <span className="field__label">Database</span>
        <ConnectionCard />
        <span className="field__hint">
          Blocks share one session: a SET, a temporary table or an open transaction carries over to the next block.
        </span>
        <div className="field__actions">
          <button className="button" onClick={() => void actions().resetDatabaseSession()}>
            <RotateCcw size={14} /> Reset session
          </button>
        </div>
      </div>

      <div className="field">
        <span className="field__label">Engine</span>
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
      </div>

      {engine === "sqlite" ? (
        <SqliteActions />
      ) : (
        <ServerConnectionEditor key={engine} engine={engine} current={connection} />
      )}
    </Modal>
  );
}

function statusText(status: DbStatus, connection: DbConnection | null, tableCount: number): string {
  if (status === "ok") return `${tableCount} table(s) and view(s)`;
  if (status === "none") return "Choose a database to run queries.";
  if (status === "missing") return "The file was moved or deleted. Point the project at its new location.";
  return connection?.engine === "sqlite"
    ? "The file exists but could not be read as a SQLite database."
    : "The server could not be reached, or refused the connection.";
}

function ConnectionCard() {
  const connection = useGraftStore((s) => s.connection);
  const dbStatus = useGraftStore((s) => s.dbStatus);
  const tableCount = useGraftStore((s) => s.dbSchema.length);
  const hasProblem = dbStatus === "missing" || dbStatus === "error";
  const EngineIcon = isServerConnection(connection) ? Server : Database;

  return (
    <div className={`connection-card${hasProblem ? " is-problem" : ""}`}>
      <div className="connection-card__icon">{hasProblem ? <TriangleAlert size={18} /> : <EngineIcon size={18} />}</div>
      <div className="connection-card__body">
        <div className="connection-card__title">{connection ? ENGINE_LABEL[connection.engine] : "No database"}</div>
        <div className="connection-card__path">
          {connection?.engine === "sqlite" ? connection.path : describeConnection(connection)}
        </div>
        <div className="connection-card__status">{statusText(dbStatus, connection, tableCount)}</div>
      </div>
      <button
        className="icon-button"
        title="Check the connection again"
        disabled={!connection}
        onClick={() => void useGraftStore.getState().refreshSchema()}
      >
        <RefreshCw size={14} />
      </button>
    </div>
  );
}

function SqliteActions() {
  return (
    <div className="field__actions">
      <button className="button" onClick={() => void useGraftStore.getState().relinkDatabaseFromDialog()}>
        <FolderOpen size={14} /> Choose a SQLite file…
      </button>
    </div>
  );
}

/** Edit the server connection; nothing changes until "Use this connection". */
function ServerConnectionEditor({ engine, current }: { engine: DbEngine; current: DbConnection | null }) {
  const [draft, setDraft] = useState<ServerConnection>(() =>
    isServerConnection(current) && current.engine === engine
      ? current
      : blankServerConnection(engine as ServerConnection["engine"]),
  );
  const [password, setPassword] = useState("");
  const [hasSavedPassword, setHasSavedPassword] = useState(false);
  const [pickedConnection, setPickedConnection] = useState<ServerConnection | null>(null);
  const [isApplying, setApplying] = useState(false);
  const notify = useGraftStore((s) => s.notify);

  useEffect(() => {
    if (!draft.credentialId) {
      setHasSavedPassword(false);
      return;
    }
    hasPassword(draft.credentialId)
      .then(setHasSavedPassword)
      .catch((error) => notify("error", "Could not read the keychain.", String(error)));
  }, [draft.credentialId, notify]);

  const apply = async () => {
    setApplying(true);
    // An untouched password field keeps the saved password.
    await useGraftStore.getState().changeConnection(draft, password || (hasSavedPassword ? null : ""));
    setApplying(false);
    setPassword("");
  };

  const pickSavedConnection = (connection: ServerConnection) => {
    setDraft(connection);
    setPickedConnection(connection);
    setPassword("");
  };

  return (
    <>
      <SavedConnectionPicker current={draft} onPick={pickSavedConnection} engine={draft.engine} />
      <ServerConnectionForm
        connection={draft}
        onChange={(edited) => setDraft(detachCredentialIfRetargeted(edited, pickedConnection))}
        password={password}
        onPasswordChange={setPassword}
        hasSavedPassword={hasSavedPassword}
      />
      <div className="field__actions">
        <button
          className="button button--primary"
          disabled={isApplying || findMissingServerField(draft) !== null}
          onClick={() => void apply()}
        >
          {isApplying ? "Connecting…" : "Use this connection"}
        </button>
      </div>
    </>
  );
}
