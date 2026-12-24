/**
 * Native dialogs, served by the backend (`src-tauri/src/dialogs.rs`).
 *
 * The webview has no direct access to the dialog plugin: going through these
 * commands lets the backend fix the filters and grant file access only to the
 * paths the user actually picked (import/export files). Every picker resolves
 * to `null` when the user cancels.
 */
import { invoke } from "@tauri-apps/api/core";

export const pickProjectFile = () => invoke<string | null>("pick_project_file");

export const pickSqliteFile = () => invoke<string | null>("pick_sqlite_file");

export const pickDirectory = () => invoke<string | null>("pick_directory");

/** Folder to export files into — the backend grants writing files in it. */
export const pickExportDirectory = (title: string) => invoke<string | null>("pick_export_directory", { title });

/** A folder to import files from — the backend grants reading the files directly in it. */
export const pickImportDirectory = (title: string) => invoke<string | null>("pick_import_directory", { title });

/** `.json` / `.csv` / `.sql` to import — the backend grants read access to it. */
export const pickImportFile = () => invoke<string | null>("pick_import_file");

export interface ExportFileKind {
  /** Dialog title, e.g. "Export INSERTs". */
  title: string;
  /** File type shown in the dialog, e.g. "SQL". */
  filterName: string;
  extension: string;
}

/** Destination of an export — the backend grants write access to it. */
export const pickExportFile = (defaultName: string, kind: ExportFileKind) =>
  invoke<string | null>("pick_export_file", { defaultName, ...kind });

/** Native OK/Cancel confirmation; resolves to true when confirmed. */
export const confirmDialog = (title: string, message: string, okLabel: string) =>
  invoke<boolean>("confirm_dialog", { title, message, okLabel });

/** Mirror the "unsaved changes" state so the backend can guard window
 *  close / app quit. */
export const setUnsavedChanges = (dirty: boolean) =>
  invoke<void>("set_unsaved_changes", { dirty });

/** Add Graft's MCP server to Claude Desktop's configuration; resolves to the config file written. */
export const installInClaudeDesktop = () => invoke<string>("install_in_claude_desktop");

/** Grey out the menu bar items that need an open project, or enable them. */
export const setProjectCommandsEnabled = (enabled: boolean) =>
  invoke<void>("set_project_commands_enabled", { enabled });
