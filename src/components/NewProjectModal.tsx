import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Database, FolderOpen, Sparkles } from "lucide-react";
import { pickDirectory, pickSqliteFile } from "../native";
import { useGraftStore } from "../store/useGraftStore";
import type { DbType } from "../types";
import { Modal } from "./ui/Modal";

const ENGINES: { value: DbType; label: string; isAvailable: boolean }[] = [
  { value: "sqlite", label: "SQLite", isAvailable: true },
  { value: "postgres", label: "PostgreSQL", isAvailable: false },
  { value: "mysql", label: "MySQL", isAvailable: false },
];

type DatabaseChoice = "new" | "existing";

/** Create a project: name, folder, database (new or existing), starter canvas. */
export function NewProjectModal({ onClose }: { onClose: () => void }) {
  const createProject = useGraftStore((s) => s.createProject);
  const notify = useGraftStore((s) => s.notify);

  const [name, setName] = useState("my-database");
  const [directory, setDirectory] = useState("");
  const [databaseChoice, setDatabaseChoice] = useState<DatabaseChoice>("new");
  const [existingDbFile, setExistingDbFile] = useState("");
  const [withSampleCanvas, setWithSampleCanvas] = useState(true);
  const [isCreating, setCreating] = useState(false);

  useEffect(() => {
    invoke<string>("default_project_dir")
      .then(setDirectory)
      .catch((error) => notify("error", "Could not find a default project folder.", String(error)));
  }, [notify]);

  const trimmedName = name.trim();
  const isUsingExisting = databaseChoice === "existing";
  const canCreate =
    trimmedName.length > 0 && directory.length > 0 && (!isUsingExisting || existingDbFile.length > 0) && !isCreating;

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
      const isCreated = await createProject({
        name: trimmedName,
        directory,
        dbType: "sqlite",
        existingDbFile: isUsingExisting ? existingDbFile : null,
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
          {ENGINES.map((engine) => (
            <button
              key={engine.value}
              className={`segmented__option${engine.value === "sqlite" ? " is-active" : ""}`}
              disabled={!engine.isAvailable}
              title={engine.isAvailable ? undefined : "Coming in the next release"}
            >
              {engine.label}
              {!engine.isAvailable && <span className="soon-tag">soon</span>}
            </button>
          ))}
        </div>
      </div>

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

      <label className="checkbox">
        <input type="checkbox" checked={withSampleCanvas} onChange={(event) => setWithSampleCanvas(event.target.checked)} />
        <span>
          Start with a sample canvas
          <span className="field__hint">Three linked blocks (create tables → seed → report) to see how chains run.</span>
        </span>
      </label>
    </Modal>
  );
}
