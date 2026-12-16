/**
 * The open project: its file, its database connection, its cached schema, and
 * the project lifecycle (create, open, save, rename, relink, close).
 */
import { invoke } from "@tauri-apps/api/core";
import { pickProjectFile, pickSqliteFile } from "../../native";
import type { DbSchema, DbType, NotebookFile, RecentProject } from "../../types";
import type { GraftState, SliceCreator } from "../graftState";
import { createId, type Page } from "../canvasModel";
import { deserializeProject, serializeProject } from "../notebookFormat";
import { snapshotProject } from "../projectSnapshot";
import { loadRecentProjects, withRecentProject, withoutRecentProject } from "../recentProjects";
import { buildSampleCanvas } from "../sampleCanvas";
import {
  confirmDiscardChanges,
  markProjectSaved,
  stopTrackingProject,
} from "../unsavedChanges";

/** Which top-level screen is shown. */
export type View = "home" | "canvas";

/**
 * - `none`    : the project has no database configured
 * - `ok`      : the database answered the last introspection
 * - `missing` : the SQLite file no longer exists (moved or deleted). Queries
 *               are refused rather than silently creating an empty database.
 * - `error`   : the database exists but could not be read
 */
export type DbStatus = "none" | "ok" | "missing" | "error";

export interface NewProjectOptions {
  name: string;
  directory: string;
  dbType: DbType;
  /** Existing SQLite file to use; empty means "create <name>.db". */
  existingDbFile?: string | null;
  /** Start with the sample migration → seed → report chain. */
  withSampleCanvas: boolean;
}

export interface ProjectSlice {
  view: View;
  projectName: string | null;
  /** Absolute path of the `.graft` file; null while no project is open. */
  projectPath: string | null;
  dbType: DbType;
  /** SQLite database file of the project, or null if none. */
  dbPath: string | null;
  dbStatus: DbStatus;
  /** Full database structure (types, PKs, foreign keys), cached in the file. */
  dbSchema: DbSchema;
  /** `table → column names`, the shape CodeMirror and the sidebar consume. */
  schema: Record<string, string[]>;
  recentProjects: RecentProject[];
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
  renameProject: (name: string) => void;
  /** Point the project at another SQLite file (picked in a native dialog). */
  relinkDatabaseFromDialog: () => Promise<void>;
  /** Re-read the database structure. Only project creation may create the
   *  SQLite file; otherwise a missing file is reported as `missing`. */
  refreshSchema: (options?: { mayCreateDatabase?: boolean }) => Promise<void>;
  saveProject: () => Promise<void>;
}

function flattenSchema(dbSchema: DbSchema): Record<string, string[]> {
  return Object.fromEntries(dbSchema.map((table) => [table.name, table.columns.map((column) => column.name)]));
}

const EMPTY_PROJECT = {
  projectName: null,
  projectPath: null,
  dbType: "sqlite" as DbType,
  dbPath: null,
  dbStatus: "none" as DbStatus,
  dbSchema: [],
  schema: {},
  snippets: [],
  nodes: [],
  edges: [],
  focusedBlockId: null,
};

function singlePage(page: Omit<Page, "id" | "name">): Page {
  return { id: createId("page"), name: "Page 1", ...page };
}

async function writeProjectFile(state: GraftState, projectPath: string) {
  await invoke("save_notebook", {
    path: projectPath,
    contents: JSON.stringify(serializeProject(snapshotProject(state)), null, 2),
  });
}

export const createProjectSlice: SliceCreator<ProjectSlice> = (set, get) => {
  const rememberCurrentProject = () => {
    const { projectName, projectPath, dbType, dbPath, recentProjects } = get();
    if (!projectPath) return;
    set({
      recentProjects: withRecentProject(recentProjects, {
        name: projectName ?? "untitled",
        projectPath,
        dbType,
        dbPath,
      }),
    });
  };

  return {
    view: "home",
    ...EMPTY_PROJECT,
    recentProjects: loadRecentProjects(),
    isDirty: false,

    goHome: () => set({ view: "home" }),

    resumeProject: () => {
      if (get().projectPath) set({ view: "canvas" });
    },

    createProject: async (options) => {
      if (!(await confirmDiscardChanges(get()))) return false;
      const paths = await invoke<{ projectPath: string; dbPath: string }>("create_project_paths", {
        dir: options.directory,
        name: options.name,
      });
      const chosenDbFile = options.existingDbFile?.trim();
      const dbPath = options.dbType === "sqlite" ? chosenDbFile || paths.dbPath : null;
      const firstPage = singlePage(
        options.withSampleCanvas ? buildSampleCanvas() : { nodes: [], edges: [] },
      );

      set({
        ...EMPTY_PROJECT,
        view: "canvas",
        projectName: options.name,
        projectPath: paths.projectPath,
        dbType: options.dbType,
        dbPath,
        pages: [firstPage],
        activePageId: firstPage.id,
        nodes: firstPage.nodes,
        edges: firstPage.edges,
      });

      // Introspecting also creates a new SQLite file, so the very first save
      // already carries the schema and the database exists on disk.
      await get().refreshSchema({ mayCreateDatabase: true });
      await writeProjectFile(get(), paths.projectPath);
      markProjectSaved(get());
      set({ isDirty: false });
      rememberCurrentProject();
      return true;
    },

    openProjectByPath: async (projectPath) => {
      if (!(await confirmDiscardChanges(get()))) return;
      let project;
      try {
        const contents = await invoke<string>("load_notebook", { path: projectPath });
        project = deserializeProject(JSON.parse(contents) as NotebookFile);
      } catch (error) {
        set({ recentProjects: withoutRecentProject(get().recentProjects, projectPath) });
        get().notify("error", "Could not open the project.", String(error));
        return;
      }

      const activePage = project.pages[0];
      set({
        ...EMPTY_PROJECT,
        view: "canvas",
        projectName: project.name,
        projectPath,
        dbType: project.dbType,
        dbPath: project.dbPath,
        // The cached structure is usable right away; refreshSchema() then
        // reconciles it with the database as it is now.
        dbSchema: project.dbSchema,
        schema: flattenSchema(project.dbSchema),
        dbStatus: project.dbPath ? "ok" : "none",
        snippets: project.snippets,
        pages: project.pages,
        activePageId: activePage.id,
        nodes: activePage.nodes,
        edges: activePage.edges,
      });
      markProjectSaved(get());
      set({ isDirty: false });
      rememberCurrentProject();
      void get().refreshSchema();
    },

    openProjectFromDialog: async () => {
      const path = await pickProjectFile();
      if (path) await get().openProjectByPath(path);
    },

    closeProject: async () => {
      if (!(await confirmDiscardChanges(get()))) return;
      stopTrackingProject();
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

    renameProject: (name) => {
      const trimmed = name.trim();
      if (!trimmed || trimmed === get().projectName) return;
      set({ projectName: trimmed });
    },

    relinkDatabaseFromDialog: async () => {
      const dbPath = await pickSqliteFile();
      if (!dbPath) return;
      set({ dbType: "sqlite", dbPath });
      await get().refreshSchema();
      if (get().dbStatus === "ok") get().notify("success", "Database linked.");
    },

    refreshSchema: async (options) => {
      const { dbPath } = get();
      if (!dbPath) {
        set({ dbStatus: "none", schema: {}, dbSchema: [] });
        return;
      }
      // An existing project whose file vanished must not get a fresh empty
      // database created behind the user's back.
      try {
        const exists = await invoke<boolean>("path_exists", { path: dbPath });
        if (!exists && !options?.mayCreateDatabase) {
          set({ dbStatus: "missing" });
          return;
        }
        const dbSchema = await invoke<DbSchema>("introspect_schema", { dbPath });
        set({ dbSchema, schema: flattenSchema(dbSchema), dbStatus: "ok" });
      } catch (error) {
        set({ dbStatus: "error" });
        get().notify("error", "Could not read the database schema.", String(error));
      }
    },

    saveProject: async () => {
      const { projectPath } = get();
      if (!projectPath) return;
      try {
        await writeProjectFile(get(), projectPath);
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
