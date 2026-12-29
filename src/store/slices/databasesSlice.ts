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
import {
  allNodes,
  confirmLosingRowEdits,
  confirmMovingDatabase,
  countRowEditsIn,
  resultHoldersOn,
  thereArePendingChanges,
  withoutRowEditsLeftBehind,
  withoutRowEditsOf,
} from "../pendingRowEdits";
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
  /** Point an added database somewhere else (another file, server, account);
   *  its blocks follow it. The password typed is kept in the keychain (null
   *  keeps the saved one). Its session is closed first. Asks before losing
   *  pending changes to the rows of the database left. Resolves to whether
   *  the connection changed. */
  changeDatabaseConnection: (id: string, connection: DbConnection, password: string | null) => Promise<boolean>;
  /** Remove a database, after asking when blocks run on it (they then wait
   *  for another database rather than run on a wrong one) or when changes to
   *  its rows are pending (they are lost). */
  removeDatabase: (id: string) => Promise<void>;
  /** Show this database in the explorer (null: the main one). */
  exploreDatabase: (id: string | null) => Promise<void>;
  /** Run a block on this database from now on (null: the main one). Its
   *  result, from the previous one, is put away: asks first when it holds
   *  pending changes. */
  setBlockDatabase: (blockId: string, databaseId: string | null) => Promise<void>;
}

export const createDatabasesSlice: SliceCreator<DatabasesSlice> = (set, get) => {
  const countBlocksOn = (databaseId: string) =>
    allNodes(get()).filter((node) => isSqlNode(node) && node.data.databaseId === databaseId).length;

  /** The connection to keep, its password in the keychain; null when the
   *  keychain refused it (the user is told). */
  const withSavedPassword = async (connection: DbConnection, password: string | null) => {
    if (connection.engine === "sqlite" || password === null) return connection;
    try {
      return await rememberPassword(connection, password);
    } catch (error) {
      get().notify("error", "Could not save the password in the keychain.", String(error));
      return null;
    }
  };

  /** A database leaving the project, or moving, must not keep its session
   *  (and a transaction left open in it) alive behind the user's back. */
  const closeSessionOf = async (database: ProjectDatabase) => {
    try {
      await resetSession(database.connection);
    } catch (error) {
      get().notify("error", `Could not close the session on ${database.name}.`, String(error));
    }
  };

  return {
    addedDatabases: [],
    activeDatabaseId: null,
    mainDbSchema: [],

    addDatabase: async (name, connection, password) => {
      const saved = await withSavedPassword(connection, password);
      if (!saved) return null;
      const database: ProjectDatabase = {
        id: createId("database"),
        name: uniqueDatabaseName(get().addedDatabases, name),
        connection: saved,
      };
      set({ addedDatabases: [...get().addedDatabases, database] });
      await get().includeDatabaseForClaude(saved);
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

    changeDatabaseConnection: async (id, connection, password) => {
      const database = get().addedDatabases.find((candidate) => candidate.id === id);
      if (!database || !(await confirmMovingDatabase(get(), id, connection))) return false;
      const saved = await withSavedPassword(connection, password);
      if (!saved) return false;
      await closeSessionOf(database);
      set(withoutRowEditsLeftBehind(get(), id, saved));
      set({
        addedDatabases: get().addedDatabases.map((candidate) =>
          candidate.id === id ? { ...candidate, connection: saved } : candidate,
        ),
      });
      await get().includeDatabaseForClaude(saved);
      // The explorer shows it at its new place; its old structure would mislead.
      if (get().activeDatabaseId === id) {
        set({ dbSchema: [], dbRoutines: [], dbEnums: [], dbSequences: [], schema: {} });
        await get().refreshSchema();
      } else {
        await get().exploreDatabase(id);
      }
      await get().refreshTransactionState();
      return true;
    },

    removeDatabase: async (id) => {
      const database = get().addedDatabases.find((candidate) => candidate.id === id);
      if (!database) return;
      const blockCount = countBlocksOn(id);
      const editCount = countRowEditsIn(resultHoldersOn(get(), id));
      const consequences = [
        blockCount > 0 &&
          `${blockCount} block(s) run on it. They won't run until you pick another database for them.`,
        editCount > 0 && `${thereArePendingChanges(editCount)} Removing the database loses them.`,
      ].filter(Boolean);
      if (consequences.length > 0) {
        const isConfirmed = await confirmDialog(`Remove ${database.name}?`, consequences.join("\n\n"), "Remove");
        if (!isConfirmed) return;
      }
      set(withoutRowEditsOf(get(), new Set(resultHoldersOn(get(), id).map((node) => node.id))));
      if (get().activeDatabaseId === id) await get().exploreDatabase(null);
      set({ addedDatabases: get().addedDatabases.filter((candidate) => candidate.id !== id) });
      await closeSessionOf(database);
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

    setBlockDatabase: async (blockId, databaseId) => {
      const editCount = countRowEditsIn(get().nodes.filter((node) => node.id === blockId));
      const consequence = "They belong to the block's current database: changing it loses them.";
      if (editCount > 0 && !(await confirmLosingRowEdits(editCount, consequence, "Change database"))) return;
      set(withoutRowEditsOf(get(), new Set([blockId])));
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
