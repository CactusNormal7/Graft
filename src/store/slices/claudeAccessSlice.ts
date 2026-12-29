/**
 * The switch that lets Claude change this project's databases (through
 * graft-mcp), and the production marks that keep it off some servers. Both are
 * kept on this machine by the backend, never in the project file.
 */
import {
  allowClaudeWrites,
  coverDatabaseForClaude,
  forbidClaudeWrites,
  readClaudeWriteAccess,
  setProductionServer,
  syncProductionServers,
  type ClaudeWriteAccess,
} from "../../claudeAccess";
import { describeConnection, type DbConnection } from "../../domain/connections";
import { databaseChoices } from "../../domain/projectDatabases";
import { confirmDialog } from "../../native";
import type { GraftState, SliceCreator } from "../graftState";
import {
  productionServers,
  withProductionFlag,
  withProductionServers,
} from "../savedConnections";

export const NO_CLAUDE_ACCESS: ClaudeWriteAccess = { isAllowed: false, covered: [], productionServers: [] };

export interface ClaudeAccessSlice {
  /** The open project's switch; `covered` follows the order of `databaseChoices`. */
  claudeWriteAccess: ClaudeWriteAccess;
  refreshClaudeAccess: () => Promise<void>;
  /** Turn the switch on for the databases the project has now, after a warning, or off. */
  setClaudeWrites: (isAllowed: boolean) => Promise<void>;
  /** The user just added or moved this database: the switch, when on, includes it. */
  includeDatabaseForClaude: (connection: DbConnection) => Promise<void>;
  /** Give the backend the production marks kept here, and take back those only it still has. */
  syncProductionMarks: () => Promise<boolean>;
  setSavedConnectionProduction: (id: string, isProduction: boolean) => Promise<void>;
}

const projectDatabases = (state: GraftState) => databaseChoices(state.connection, state.addedDatabases);

function warningBeforeWrites(state: GraftState): string {
  const choices = projectDatabases(state);
  const listOf = (databases: typeof choices) =>
    databases.map(({ name, connection }) => `${name} (${describeConnection(connection)})`).join(", ");
  const { productionServers } = state.claudeWriteAccess;
  const writable = choices.filter((_, index) => !productionServers[index]);
  const production = choices.filter((_, index) => productionServers[index]);
  return [
    writable.length > 0
      ? `Claude will be able to add, change and delete rows and tables in ${listOf(writable)}, without Graft asking you each time.`
      : "Every database of this project is on a server marked as production: Claude won't be able to change any.",
    "Graft can't undo what Claude does there: keep a backup. Each write is recorded as a block on the canvas.",
    production.length > 0 && writable.length > 0 && `On a server marked as production, never changed by Claude: ${listOf(production)}.`,
    "This is for this project on this computer only. You can turn it off at any time.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const createClaudeAccessSlice: SliceCreator<ClaudeAccessSlice> = (set, get) => ({
  claudeWriteAccess: NO_CLAUDE_ACCESS,

  refreshClaudeAccess: async () => {
    const { projectPath } = get();
    if (!projectPath) return;
    const connections = projectDatabases(get()).map(({ connection }) => connection);
    try {
      const claudeWriteAccess = await readClaudeWriteAccess(projectPath, connections);
      // Another project may have been opened in the meantime.
      if (get().projectPath === projectPath) set({ claudeWriteAccess });
    } catch (error) {
      set({ claudeWriteAccess: NO_CLAUDE_ACCESS });
      get().notify("error", "Could not read whether Claude may change this project's databases.", String(error));
    }
  },

  setClaudeWrites: async (isAllowed) => {
    const { projectPath } = get();
    if (!projectPath) return;
    if (isAllowed) {
      // First, so that the warning names what stays forbidden.
      if (!(await get().syncProductionMarks())) return;
      await get().refreshClaudeAccess();
      const isConfirmed = await confirmDialog(
        "Let Claude change these databases?",
        warningBeforeWrites(get()),
        "Let Claude write",
      );
      if (!isConfirmed) return;
    }
    try {
      if (isAllowed) {
        await allowClaudeWrites(
          projectPath,
          projectDatabases(get()).map(({ connection }) => connection),
        );
      } else {
        await forbidClaudeWrites(projectPath);
      }
    } catch (error) {
      const wanted = isAllowed ? "let Claude change the databases" : "stop Claude from changing the databases";
      get().notify("error", `Could not ${wanted}.`, String(error));
    }
    await get().refreshClaudeAccess();
  },

  includeDatabaseForClaude: async (connection) => {
    const { projectPath } = get();
    if (!projectPath) return;
    try {
      const isIncluded = await coverDatabaseForClaude(projectPath, connection);
      const { productionServers } = await readClaudeWriteAccess(projectPath, [connection]);
      if (isIncluded && !productionServers[0]) {
        get().notify(
          "info",
          `Claude can change ${describeConnection(connection)} too.`,
          "This project lets Claude change its databases. Turn it off in the project settings.",
        );
      }
    } catch (error) {
      get().notify("error", "Could not update what Claude may change.", String(error));
    }
    await get().refreshClaudeAccess();
  },

  syncProductionMarks: async () => {
    try {
      const marked = await syncProductionServers(productionServers(get().savedConnections));
      set({ savedConnections: withProductionServers(get().savedConnections, marked) });
      return true;
    } catch (error) {
      get().notify("error", "Could not save which servers are production for Claude.", String(error));
      return false;
    }
  },

  setSavedConnectionProduction: async (id, isProduction) => {
    const saved = get().savedConnections.find((candidate) => candidate.id === id);
    if (!saved) return;
    set({ savedConnections: withProductionFlag(get().savedConnections, id, isProduction) });
    try {
      await setProductionServer(saved.connection, isProduction);
    } catch (error) {
      const consequence = isProduction
        ? "Claude may still change this server: turn its access off in the project settings."
        : "Claude still can't change this server.";
      get().notify("error", "Could not save the production mark for Claude.", `${consequence}\n${String(error)}`);
    }
    await get().refreshClaudeAccess();
  },
});
