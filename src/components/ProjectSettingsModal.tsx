import { useState } from "react";
import { Database, FolderOpen, RefreshCw, TriangleAlert } from "lucide-react";
import { useGraftStore } from "../store/useGraftStore";
import { Modal } from "./ui/Modal";

/** Rename the project and see or change the database it works on. */
export function ProjectSettingsModal() {
  const isOpen = useGraftStore((s) => s.isProjectSettingsOpen);
  // Mounted only while open, so the name field starts from the current name.
  return isOpen ? <ProjectSettingsDialog /> : null;
}

function ProjectSettingsDialog() {
  const projectName = useGraftStore((s) => s.projectName);
  const projectPath = useGraftStore((s) => s.projectPath);
  const dbPath = useGraftStore((s) => s.dbPath);
  const dbStatus = useGraftStore((s) => s.dbStatus);
  const tableCount = useGraftStore((s) => s.dbSchema.length);
  const actions = useGraftStore.getState;
  const [nameDraft, setNameDraft] = useState(projectName ?? "");

  const close = () => {
    actions().renameProject(nameDraft);
    actions().setProjectSettingsOpen(false);
  };

  return (
    <Modal
      title="Project settings"
      subtitle={projectPath ?? undefined}
      onClose={close}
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
        <div className={`connection-card${dbStatus === "missing" || dbStatus === "error" ? " is-problem" : ""}`}>
          <div className="connection-card__icon">
            {dbStatus === "missing" || dbStatus === "error" ? <TriangleAlert size={18} /> : <Database size={18} />}
          </div>
          <div className="connection-card__body">
            <div className="connection-card__title">SQLite</div>
            <div className="connection-card__path">{dbPath ?? "No database file"}</div>
            <div className="connection-card__status">
              {dbStatus === "ok" && `${tableCount} table(s) and view(s)`}
              {dbStatus === "missing" && "The file was moved or deleted. Point the project at its new location."}
              {dbStatus === "error" && "The file exists but could not be read as a SQLite database."}
              {dbStatus === "none" && "Choose a database file to run queries."}
            </div>
          </div>
        </div>
        <div className="field__actions">
          <button className="button" onClick={() => void actions().relinkDatabaseFromDialog()}>
            <FolderOpen size={14} /> Choose another file…
          </button>
          <button className="button" disabled={!dbPath} onClick={() => void actions().refreshSchema()}>
            <RefreshCw size={14} /> Check again
          </button>
        </div>
        <span className="field__hint">PostgreSQL and MySQL connections are coming next.</span>
      </div>
    </Modal>
  );
}
