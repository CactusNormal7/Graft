/**
 * Whether Claude may change the databases of a project, and which servers it
 * must never write to: calls to `src-tauri/src/claude_access.rs`, which keeps
 * both on this machine, where graft-mcp reads them.
 */
import { invoke } from "@tauri-apps/api/core";
import type { DbConnection, ServerConnection } from "./domain/connections";

export interface ClaudeWriteAccess {
  isAllowed: boolean;
  /** For each database asked about, whether the permission includes it. */
  covered: boolean[];
  /** For each of them, the server marked as production it is on, which Claude
   *  never changes. Broader than the app's own mark: any user or database of
   *  that server counts. */
  productionServers: (ServerConnection | null)[];
}

/** Whether some database is within reach: with every one on a production
 *  server, all writes are refused. */
export const canClaudeWrite = ({ isAllowed, productionServers }: ClaudeWriteAccess) =>
  isAllowed && productionServers.some((server) => server === null);

export const readClaudeWriteAccess = (projectPath: string, databases: DbConnection[]) =>
  invoke<ClaudeWriteAccess>("claude_write_access", { projectPath, databases });

/** Let Claude change these databases of the project, and only these. */
export const allowClaudeWrites = (projectPath: string, databases: DbConnection[]) =>
  invoke<void>("allow_claude_writes", { projectPath, databases });

export const forbidClaudeWrites = (projectPath: string) => invoke<void>("forbid_claude_writes", { projectPath });

/** Add a database to the permission; resolves to false when there is none. */
export const coverDatabaseForClaude = (projectPath: string, database: DbConnection) =>
  invoke<boolean>("cover_database_for_claude", { projectPath, database });

/** Add production marks to those the backend keeps; resolves to all of them. */
export const syncProductionServers = (servers: ServerConnection[]) =>
  invoke<ServerConnection[]>("sync_production_servers", { servers });

export const setProductionServer = (server: ServerConnection, isProduction: boolean) =>
  invoke<void>("set_production_server", { server, isProduction });
