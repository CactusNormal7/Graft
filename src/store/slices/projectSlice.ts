/**
 * The open project: its file, its database connection, its cached schema, and
 * the project lifecycle (create, open, save, rename, relink, close).
 */
import { invoke } from "@tauri-apps/api/core";
import {
  deletePassword,
  introspectSchema,
  newCredentialId,
  resetSession,
  savePassword,
} from "../../database";
import {
  describeConnection,
  isServerConnection,
  type DbConnection,
  type ServerConnection,
} from "../../domain/connections";
import { confirmDialog, pickProjectFile, pickSqliteFile } from "../../native";
import type { DbSchema, EnumInfo, NotebookFile, RecentProject, RoutineInfo, SequenceInfo } from "../../types";
import type { GraftState, SliceCreator } from "../graftState";
import { createId, sortGroupsFirst, type Page } from "../canvasModel";
import { deserializeNodes, deserializeProject, serializeProject } from "../notebookFormat";
import { activeConnection, pagesWithActiveCommitted, snapshotProject } from "../projectSnapshot";
import { confirmMovingDatabase, withoutRowEditsLeftBehind } from "../pendingRowEdits";
import { loadRecentProjects, withRecentProject, withoutRecentProject } from "../recentProjects";
import {
  loadSavedConnections,
  savedConnectionLabel,
  withSavedConnection,
  withSavedConnectionName,
  withoutSavedConnection,
  type SavedConnection,
} from "../savedConnections";
import { NO_CLAUDE_ACCESS } from "./claudeAccessSlice";
import { buildSampleCanvas } from "../sampleCanvas";
import {
  forgetProjectFileContents,
  knownProjectFileContents,
  readOutsideChange,
  rememberProjectFileContents,
} from "../projectFileSync";
import { keepClaudeRuns, mergeExternalBlocks } from "../../domain/externalMerge";
import { findClaudeRunNews, mayHaveChangedStructure, type FinishedRun } from "../../domain/claudeRun";
import { describeSchemaChanges, diffSchemas, hasSchemaChanges, summarizeSchemaChanges } from "../../domain/schemaChanges";
import { compareSchemas } from "../../domain/schemaCompare";
import {
  confirmDiscardChanges,
  hasUnsavedChanges,
  markProjectSaved,
  stopTrackingProject,
  unsavedWork,
} from "../unsavedChanges";

/** Which top-level screen is shown. */
export type View = "home" | "canvas";

/**
 * - `none`    : the project has no database configured
 * - `ok`      : the database answered the last introspection
 * - `missing` : the SQLite file no longer exists (moved or deleted). Queries
 *               are refused rather than silently creating an empty database.
 * - `error`   : the database could not be read, or the server not reached
 */
export type DbStatus = "none" | "ok" | "missing" | "error";

/** The database a new project starts with. */
export type NewProjectDatabase =
  /** `existingFile` empty means "create <name>.db next to the project". */
  | { engine: "sqlite"; existingFile: string | null }
  /** `password` empty means "no password" (e.g. trust authentication);
   *  null keeps the one already in the keychain (a saved connection). */
  | { engine: "server"; server: ServerConnection; password: string | null };

export interface NewProjectOptions {
  name: string;
  directory: string;
  database: NewProjectDatabase;
  /** Start with the sample migration → seed → report chain. */
  withSampleCanvas: boolean;
}

export interface ProjectSlice {
  view: View;
  projectName: string | null;
  /** Absolute path of the `.graft` file; null while no project is open. */
  projectPath: string | null;
  /** The project's database (SQLite file or server), or null if none. */
  connection: DbConnection | null;
  dbStatus: DbStatus;
  /** Full database structure (types, PKs, foreign keys), cached in the file. */
  dbSchema: DbSchema;
  /** Stored functions and procedures; read live, not cached in the file. */
  dbRoutines: RoutineInfo[];
  /** PostgreSQL enum types. */
  dbEnums: EnumInfo[];
  /** PostgreSQL sequences; empty on the other engines. */
  dbSequences: SequenceInfo[];
  /** `table → column names`, the shape CodeMirror and the sidebar consume. */
  schema: Record<string, string[]>;
  recentProjects: RecentProject[];
  /** Server connections that worked, offered again for the next project. */
  savedConnections: SavedConnection[];
  /** Debounced "unsaved changes" flag for the UI (see `unsavedChanges.ts`). */
  isDirty: boolean;

  goHome: () => void;
  resumeProject: () => void;
  /** Resolves to false when the user chose to keep their unsaved changes. */
  createProject: (options: NewProjectOptions) => Promise<boolean>;
  openProjectByPath: (projectPath: string) => Promise<void>;
  openProjectFromDialog: () => Promise<void>;
  closeProject: () => Promise<void>;
  removeRecentProject: (projectPath: string) => void;
  /** Asks first when the connection is marked as production: the mark goes with it. */
  forgetSavedConnection: (id: string) => Promise<void>;
  renameSavedConnection: (id: string, name: string) => void;
  renameProject: (name: string) => void;
  /** Point the project at another SQLite file (picked in a native dialog). */
  relinkDatabaseFromDialog: () => Promise<void>;
  /** Point the project at another database. For a server, `password`
   *  replaces the saved one (empty string forgets it); null keeps it. */
  changeConnection: (connection: DbConnection, password: string | null) => Promise<void>;
  /** Start a fresh database session for the blocks (see `src-tauri/src/db/session.rs`). */
  resetDatabaseSession: () => Promise<void>;
  /** Re-read the database structure. Only project creation may create the
   *  SQLite file; otherwise a missing file is reported as `missing`. With
   *  `reportChangesSince`, a toast tells what changed since that schema. */
  refreshSchema: (options?: { mayCreateDatabase?: boolean; reportChangesSince?: DbSchema }) => Promise<void>;
  saveProject: () => Promise<void>;
  /** When the project file changed outside Graft (git pull, another editor):
   *  reload it, after asking when that would lose unsaved changes.
   *  Resolves to whether the project was reloaded. */
  checkProjectFileOnDisk: () => Promise<boolean>;
  /** Compare this database's schema with `other`'s (same engine), named
   *  `otherLabel`: a note with the differences, or a toast when there are
   *  none. Resolves to the note's id, or null. */
  compareSchemaWith: (
    other: DbConnection,
    otherLabel: string,
  ) => Promise<string | null>;
}

function flattenSchema(dbSchema: DbSchema): Record<string, string[]> {
  return Object.fromEntries(dbSchema.map((table) => [table.name, table.columns.map((column) => column.name)]));
}

/** Without a write from Claude for this long, its burst is over. */
const CLAUDE_PAUSE_MS = 500;

const EMPTY_PROJECT = {
  projectName: null,
  projectPath: null,
  connection: null,
  dbStatus: "none" as DbStatus,
  dbSchema: [],
  dbRoutines: [],
  dbEnums: [],
  dbSequences: [],
  schema: {},
  addedDatabases: [],
  activeDatabaseId: null,
  mainDbSchema: [],
  snippets: [],
  nodes: [],
  edges: [],
  focusedBlockId: null,
  pageViewports: {},
  claudeWriteAccess: NO_CLAUDE_ACCESS,
};

function singlePage(page: Omit<Page, "id" | "name">): Page {
  return { id: createId("page"), name: "Page 1", ...page };
}

/** Store a server password in the keychain and point the connection at it;
 *  an empty password removes it. */
export async function rememberPassword(server: ServerConnection, password: string): Promise<ServerConnection> {
  if (!password) {
    if (server.credentialId) await deletePassword(server.credentialId);
    return { ...server, credentialId: undefined };
  }
  const credentialId = server.credentialId ?? newCredentialId();
  await savePassword(credentialId, password);
  return { ...server, credentialId };
}

/** Leaving a project or a database must not keep its sessions (and a
 *  transaction left open in one) alive behind the user's back. */
async function closeDatabaseSession(state: GraftState) {
  try {
    await resetSession();
  } catch (error) {
    state.notify("error", "Could not close the database session.", String(error));
  }
  await state.refreshTransactionState();
}

/** Save the project; false, and nothing written, when the file on disk is no
 *  longer `expected` (null: whatever it is). */
async function writeProjectFile(state: GraftState, projectPath: string, expected: string | null): Promise<boolean> {
  const contents = JSON.stringify(serializeProject(snapshotProject(state)), null, 2);
  const isWritten = await invoke<boolean>("save_notebook", { path: projectPath, contents, expected });
  if (isWritten) rememberProjectFileContents(contents);
  return isWritten;
}

/** Ask whether to reload a project file changed outside Graft, losing unsaved work. */
function confirmReloadOverUnsavedChanges(state: GraftState): Promise<boolean> {
  const name = state.projectName ?? "The project";
  return confirmDialog(
    "Project changed on disk",
    `"${name}" was changed outside Graft (a git pull, another editor). Reload it and lose your ${unsavedWork(state).join(" and ")}?`,
    "Reload",
  );
}

/** Tell what a run changed in the database structure, if anything. */
function reportSchemaChanges(get: () => GraftState, before: DbSchema, after: DbSchema) {
  const changes = diffSchemas(before, after);
  if (!hasSchemaChanges(changes)) return;
  get().notify("info", `Schema changed: ${summarizeSchemaChanges(changes)}`, describeSchemaChanges(changes));
}

export const createProjectSlice: SliceCreator<ProjectSlice> = (set, get) => {
  const rememberCurrentProject = () => {
    const { projectName, projectPath, connection, recentProjects } = get();
    if (!projectPath) return;
    set({
      recentProjects: withRecentProject(recentProjects, {
        name: projectName ?? "untitled",
        projectPath,
        engine: connection?.engine,
        connectionLabel: describeConnection(connection),
      }),
    });
  };

  /** The last check of the project file asked for: they run one after the
   *  other, so a change written during one is seen by the next. */
  let lastProjectFileCheck: Promise<boolean> = Promise.resolve(false);

  /** Put the project read from `contents` on screen, on `preferredPageId`
   *  when it still exists. Throws when the file cannot be read as a project. */
  const showProject = (projectPath: string, contents: string, preferredPageId?: string) => {
    const project = deserializeProject(JSON.parse(contents) as NotebookFile);
    const activePage = project.pages.find((page) => page.id === preferredPageId) ?? project.pages[0];
    const isReload = projectPath === get().projectPath;
    set({
      ...EMPTY_PROJECT,
      pageViewports: isReload ? get().pageViewports : {},
      view: "canvas",
      projectName: project.name,
      projectPath,
      connection: project.connection,
      addedDatabases: project.addedDatabases,
      // The cached structure is usable right away; refreshSchema() then
      // reconciles it with the database as it is now.
      dbSchema: project.dbSchema,
      schema: flattenSchema(project.dbSchema),
      dbStatus: project.connection ? "ok" : "none",
      snippets: project.snippets,
      pages: project.pages,
      activePageId: activePage.id,
      nodes: activePage.nodes,
      edges: activePage.edges,
    });
    rememberProjectFileContents(contents);
    markProjectSaved(get());
    set({ isDirty: false });
    void get().refreshClaudeAccess();
  };

  let schemaRefreshTimer: ReturnType<typeof setTimeout> | undefined;

  /** Refresh the schema once Claude pauses, not at each of its writes. */
  const refreshSchemaAfterClaude = () => {
    clearTimeout(schemaRefreshTimer);
    schemaRefreshTimer = setTimeout(() => void get().refreshSchema(), CLAUDE_PAUSE_MS);
  };

  /** Tell what came of the SQL Claude ran, and show what it changed. */
  const reportClaudeRuns = (finishedRuns: FinishedRun[]) => {
    for (const { title, pageName, run } of finishedRuns) {
      const where = `See "${title}" on page "${pageName}".`;
      if (run.outcome === "applied") get().notify("success", `Claude changed ${run.database}.`, where);
      else if (run.outcome === "failed") get().notify("error", `Claude's change to ${run.database} failed.`, where);
      else get().notify("error", `Claude's change to ${run.database}: outcome unknown.`, where);
    }
    if (finishedRuns.some(({ run }) => mayHaveChangedStructure(run))) refreshSchemaAfterClaude();
  };

  const showPages = (changedPages: Page[]): Page[] => {
    const pages = changedPages.map((page) => ({ ...page, nodes: sortGroupsFirst(page.nodes) }));
    const activePage = pages.find((page) => page.id === get().activePageId) ?? pages[0];
    const knownIds = new Set(get().nodes.map((node) => node.id));
    get().exemptFromUndo(activePage.nodes.filter((node) => "claudeRun" in node.data && !knownIds.has(node.id)));
    set({ pages, nodes: activePage.nodes, edges: activePage.edges });
    return pages;
  };

  /** The user keeps the open version: the next save replaces the one on disk,
   *  except the records of what Claude ran, which are taken from it. */
  const keepOpenVersion = (changedContents: string) => {
    const baseContents = knownProjectFileContents();
    rememberProjectFileContents(changedContents);
    if (baseContents === null) return;
    let base: NotebookFile;
    let theirs: NotebookFile;
    try {
      base = JSON.parse(baseContents) as NotebookFile;
      theirs = JSON.parse(changedContents) as NotebookFile;
    } catch {
      return; // Not JSON any more: it holds no record to keep.
    }
    showPages(keepClaudeRuns(base, theirs, pagesWithActiveCommitted(get()), (node) => deserializeNodes([node])[0]));
  };

  /** Merge the blocks Claude created or edited in the file (graft-mcp) into
   *  the open project, unsaved edits kept. False when the change is anything
   *  else, or conflicts: the caller then offers to reload. */
  const mergeOutsideBlockChanges = (changedContents: string): boolean => {
    const baseContents = knownProjectFileContents();
    if (baseContents === null) return false;
    let base: NotebookFile;
    let theirs: NotebookFile;
    try {
      base = JSON.parse(baseContents) as NotebookFile;
      theirs = JSON.parse(changedContents) as NotebookFile;
    } catch {
      return false; // Not JSON any more: the reload question reports it.
    }
    const hadUnsavedChanges = hasUnsavedChanges(get());
    const pagesBefore = pagesWithActiveCommitted(get());
    const merged = mergeExternalBlocks(base, theirs, pagesBefore, (node) =>
      deserializeNodes([node])[0],
    );
    if (!merged) return false;
    const pages = showPages(merged);
    rememberProjectFileContents(changedContents);
    // Without local edits the project now matches the file; otherwise it stays
    // unsaved, and the next save writes the merged result.
    if (!hadUnsavedChanges) markProjectSaved(get());
    set({ isDirty: hasUnsavedChanges(get()) });
    const { finished, hasStarted } = findClaudeRunNews(pagesBefore, pages);
    reportClaudeRuns(finished);
    // A run that starts is reported once it is over.
    if (finished.length === 0 && !hasStarted) {
      get().notify("info", "Blocks changed outside Graft (by Claude) are on the canvas.");
    }
    return true;
  };

  /** One check of the project file; see `checkProjectFileOnDisk`. */
  const checkProjectFileNow = async (): Promise<boolean> => {
    const { projectPath } = get();
    if (!projectPath) return false;
    try {
      const changedContents = await readOutsideChange(projectPath);
      if (changedContents === null) return false;
      if (mergeOutsideBlockChanges(changedContents)) return true;
      if (unsavedWork(get()).length > 0 && !(await confirmReloadOverUnsavedChanges(get()))) {
        keepOpenVersion(changedContents);
        return false;
      }
      showProject(projectPath, changedContents, get().activePageId);
      get().notify("info", `Reloaded "${get().projectName}": the file changed outside Graft.`);
      void get().refreshSchema();
      return true;
    } catch (error) {
      get().notify("error", "Could not reload the project changed on disk.", String(error));
      return false;
    }
  };

  return {
    view: "home",
    ...EMPTY_PROJECT,
    recentProjects: loadRecentProjects(),
    savedConnections: loadSavedConnections(),
    isDirty: false,

    goHome: () => set({ view: "home" }),

    resumeProject: () => {
      if (get().projectPath) set({ view: "canvas" });
    },

    createProject: async (options) => {
      if (!(await confirmDiscardChanges(get()))) return false;
      await closeDatabaseSession(get());
      const paths = await invoke<{ projectPath: string; dbPath: string }>("create_project_paths", {
        dir: options.directory,
        name: options.name,
      });
      let connection: DbConnection;
      if (options.database.engine === "sqlite") {
        connection = { engine: "sqlite", path: options.database.existingFile?.trim() || paths.dbPath };
      } else {
        try {
          const { server, password } = options.database;
          connection = password === null ? server : await rememberPassword(server, password);
        } catch (error) {
          get().notify("error", "Could not save the password in the keychain.", String(error));
          return false;
        }
      }
      const firstPage = singlePage(
        options.withSampleCanvas ? buildSampleCanvas(connection.engine) : { nodes: [], edges: [] },
      );

      set({
        ...EMPTY_PROJECT,
        view: "canvas",
        projectName: options.name,
        projectPath: paths.projectPath,
        connection,
        pages: [firstPage],
        activePageId: firstPage.id,
        nodes: firstPage.nodes,
        edges: firstPage.edges,
      });

      // Introspecting also creates a new SQLite file, so the very first save
      // already carries the schema and the database exists on disk.
      await get().refreshSchema({ mayCreateDatabase: true });
      await writeProjectFile(get(), paths.projectPath, null);
      markProjectSaved(get());
      set({ isDirty: false });
      rememberCurrentProject();
      return true;
    },

    openProjectByPath: async (projectPath) => {
      if (!(await confirmDiscardChanges(get()))) return;
      await closeDatabaseSession(get());
      let contents;
      try {
        contents = await invoke<string>("load_notebook", { path: projectPath });
        showProject(projectPath, contents);
      } catch (error) {
        set({ recentProjects: withoutRecentProject(get().recentProjects, projectPath) });
        get().notify("error", "Could not open the project.", String(error));
        return;
      }
      rememberCurrentProject();
      void get().refreshSchema();
    },

    checkProjectFileOnDisk: () => {
      lastProjectFileCheck = lastProjectFileCheck.then(checkProjectFileNow);
      return lastProjectFileCheck;
    },

    openProjectFromDialog: async () => {
      const path = await pickProjectFile();
      if (path) await get().openProjectByPath(path);
    },

    closeProject: async () => {
      if (!(await confirmDiscardChanges(get()))) return;
      await closeDatabaseSession(get());
      stopTrackingProject();
      forgetProjectFileContents();
      const emptyPage = singlePage({ nodes: [], edges: [] });
      set({
        ...EMPTY_PROJECT,
        view: "home",
        isDirty: false,
        pages: [emptyPage],
        activePageId: emptyPage.id,
      });
    },

    removeRecentProject: (projectPath) =>
      set({ recentProjects: withoutRecentProject(get().recentProjects, projectPath) }),

    forgetSavedConnection: async (id) => {
      const saved = get().savedConnections.find((candidate) => candidate.id === id);
      if (!saved) return;
      if (saved.isProduction) {
        const isConfirmed = await confirmDialog(
          "Forget a production server?",
          `${savedConnectionLabel(saved)} is marked as production. Forgotten, it is no longer: Graft stops asking before changes on it, and Claude may change it in the projects that allow Claude to.`,
          "Forget",
        );
        if (!isConfirmed) return;
        await get().setSavedConnectionProduction(id, false);
      }
      set({ savedConnections: withoutSavedConnection(get().savedConnections, id) });
    },
    renameSavedConnection: (id, name) =>
      set({ savedConnections: withSavedConnectionName(get().savedConnections, id, name) }),

    renameProject: (name) => {
      const trimmed = name.trim();
      if (!trimmed || trimmed === get().projectName) return;
      set({ projectName: trimmed });
    },

    relinkDatabaseFromDialog: async () => {
      const path = await pickSqliteFile();
      if (path) await get().changeConnection({ engine: "sqlite", path }, null);
    },

    changeConnection: async (connection, password) => {
      if (!(await confirmMovingDatabase(get(), null, connection))) return;
      let next = connection;
      if (connection.engine !== "sqlite" && password !== null) {
        try {
          next = await rememberPassword(connection, password);
        } catch (error) {
          get().notify("error", "Could not save the password in the keychain.", String(error));
          return;
        }
      }
      await closeDatabaseSession(get());
      set(withoutRowEditsLeftBehind(get(), null, next));
      // The explorer follows the main database to its new place.
      set({ connection: next, activeDatabaseId: null, mainDbSchema: [] });
      await get().includeDatabaseForClaude(next);
      await get().refreshSchema();
      if (get().dbStatus === "ok") get().notify("success", "Database connected.", describeConnection(next));
    },

    resetDatabaseSession: async () => {
      await closeDatabaseSession(get());
      get().notify(
        "info",
        "Started a fresh database session.",
        "Temporary tables and settings were discarded; an open transaction was rolled back.",
      );
    },

    refreshSchema: async (options) => {
      const connection = activeConnection(get());
      if (!connection) {
        set({ dbStatus: "none", schema: {}, dbSchema: [], dbRoutines: [], dbEnums: [], dbSequences: [] });
        return;
      }
      try {
        // An existing project whose file vanished must not get a fresh empty
        // database created behind the user's back.
        if (connection.engine === "sqlite" && !options?.mayCreateDatabase) {
          const exists = await invoke<boolean>("path_exists", { path: connection.path });
          if (!exists) {
            set({ dbStatus: "missing" });
            return;
          }
        }
        const { tables, routines, enums = [], sequences = [] } = await introspectSchema(connection);
        // The connection may have changed while the server was answering.
        if (activeConnection(get()) !== connection) return;
        set({
          dbSchema: tables,
          dbRoutines: routines,
          dbEnums: enums,
          dbSequences: sequences,
          schema: flattenSchema(tables),
          dbStatus: "ok",
        });
        if (options?.reportChangesSince) reportSchemaChanges(get, options.reportChangesSince, tables);
        void get().refreshAccess();
        if (isServerConnection(connection)) {
          set({ savedConnections: withSavedConnection(get().savedConnections, connection) });
        }
      } catch (error) {
        if (activeConnection(get()) !== connection) return;
        set({ dbStatus: "error" });
        const message =
          connection.engine === "sqlite" ? "Could not read the database schema." : "Could not connect to the database.";
        get().notify("error", message, String(error));
      }
    },

    compareSchemaWith: async (other, otherLabel) => {
      const connection = activeConnection(get());
      if (!connection) {
        get().notify("info", "Link a database to this project first.");
        return null;
      }
      if (other.engine !== connection.engine) {
        get().notify("info", "Compare with a database of the same engine.");
        return null;
      }
      let otherTables: DbSchema;
      try {
        await get().refreshSchema();
        otherTables = (await introspectSchema(other)).tables;
      } catch (error) {
        get().notify("error", `Could not read the schema of ${otherLabel}.`, String(error));
        return null;
      }
      const { isIdentical, report } = compareSchemas(get().dbSchema, otherTables, otherLabel);
      if (isIdentical) {
        get().notify("success", `Same schema as ${otherLabel}.`);
        return null;
      }
      get().notify("info", `The schema differs from ${otherLabel}: the differences are in a note.`);
      return get().addNote(undefined, report);
    },

    saveProject: async () => {
      const { projectPath } = get();
      if (!projectPath) return;
      // Never write over an outside change unseen: this asks first, or reloads.
      if (await get().checkProjectFileOnDisk()) return;
      try {
        // Changed since the check (graft-mcp is writing too): look at it first.
        if (!(await writeProjectFile(get(), projectPath, knownProjectFileContents()))) return get().saveProject();
      } catch (error) {
        get().notify("error", "Could not save the project.", String(error));
        return;
      }
      markProjectSaved(get());
      set({ isDirty: false });
      rememberCurrentProject();
    },
  };
};
