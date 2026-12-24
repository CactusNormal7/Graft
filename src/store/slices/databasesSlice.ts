/**
 * The databases of the open project besides its main one: adding, renaming
 * and removing them, choosing the one the explorer shows, and pointing a
 * block at one. See domain/projectDatabases.
 */
import { resetSession } from "../../database";
import type { DbConnection } from "../../domain/connections";
import { uniqueDatabaseName, type ProjectDatabase } from "../../domain/projectDatabases";
import { confirmDialog } from "../../native";
import type { DbSchema } from "../../types";
import type { SliceCreator } from "../graftState";
import { createId, isSqlNode, patchNodeData } from "../canvasModel";
import { pagesWithActiveCommitted } from "../projectSnapshot";
import { rememberPassword } from "./projectSlice";

export interface DatabasesSlice {
  /** Databases added besides the main one (`connection`), saved in the file. */
  addedDatabases: ProjectDatabase[];
  /** The database the explorer shows and new blocks run on; null: the main one.
   *  `dbSchema`, `dbRoutines`… describe it. Not saved: a project opens on its main database. */
  activeDatabaseId: string | null;
  /** The main database's structure while another one is explored: the file caches it. */
  mainDbSchema: DbSchema;

  /** Add a database and explore it. For a server, `password` goes to the
   *  keychain (null: keep the saved one). Resolves to its id, or null. */
  addDatabase: (name: string, connection: DbConnection, password: string | null) => Promise<string | null>;
  renameDatabase: (id: string, name: string) => void;
  /** Remove a database, after asking when blocks run on it; they then wait
   *  for another database rather than run on a wrong one. */
  removeDatabase: (id: string) => Promise<void>;
  /** Show this database in the explorer (null: the main one). */
  exploreDatabase: (id: string | null) => Promise<void>;
  /** Run a block on this database from now on (null: the main one). */
  setBlockDatabase: (blockId: string, databaseId: string | null) => void;
}

export const createDatabasesSlice: SliceCreator<DatabasesSlice> = (set, get) => {
  const countBlocksOn = (databaseId: string) =>
    pagesWithActiveCommitted(get())
      .flatMap((page) => page.nodes)
      .filter((node) => isSqlNode(node) && node.data.databaseId === databaseId).length;

  return {
    addedDatabases: [],
    activeDatabaseId: null,
    mainDbSchema: [],

    addDatabase: async (name, connection, password) => {
      let saved = connection;
      if (connection.engine !== "sqlite" && password !== null) {
        try {
          saved = await rememberPassword(connection, password);
        } catch (error) {
          get().notify("error", "Could not save the password in the keychain.", String(error));
          return null;
        }
      }
      const database: ProjectDatabase = {
        id: createId("database"),
        name: uniqueDatabaseName(get().addedDatabases, name),
        connection: saved,
      };
      set({ addedDatabases: [...get().addedDatabases, database] });
      await get().exploreDatabase(database.id);
      return database.id;
    },

    renameDatabase: (id, name) => {
      const { addedDatabases } = get();
      set({
        addedDatabases: addedDatabases.map((database) =>
          database.id === id ? { ...database, name: uniqueDatabaseName(addedDatabases, name, id) } : database,
        ),
      });
    },

    removeDatabase: async (id) => {
      const database = get().addedDatabases.find((candidate) => candidate.id === id);
      if (!database) return;
      const blockCount = countBlocksOn(id);
      if (
        blockCount > 0 &&
        !(await confirmDialog(
          `Remove ${database.name}?`,
          `${blockCount} block(s) run on it. They won't run until you pick another database for them.`,
          "Remove",
        ))
      ) {
        return;
      }
      if (get().activeDatabaseId === id) await get().exploreDatabase(null);
      set({ addedDatabases: get().addedDatabases.filter((candidate) => candidate.id !== id) });
      try {
        await resetSession(database.connection);
      } catch (error) {
        get().notify("error", `Could not close the session on ${database.name}.`, String(error));
      }
    },

    exploreDatabase: async (id) => {
      const { activeDatabaseId, dbSchema, mainDbSchema } = get();
      if (id === activeDatabaseId) return;
      set({
        activeDatabaseId: id,
        mainDbSchema: activeDatabaseId === null ? dbSchema : mainDbSchema,
        // Shown until the other database answers, the old structure would mislead.
        dbSchema: id === null ? mainDbSchema : [],
        dbRoutines: [],
        dbEnums: [],
        dbSequences: [],
        schema: {},
      });
      await get().refreshSchema();
    },

    setBlockDatabase: (blockId, databaseId) => {
      set({
        nodes: patchNodeData(get().nodes, blockId, {
          databaseId: databaseId ?? undefined,
          status: "idle",
          error: null,
          errorRange: null,
        }),
      });
    },
  };
};
