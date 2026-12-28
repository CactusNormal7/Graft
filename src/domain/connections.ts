/**
 * How a project reaches its database. A SQLite project points at a local
 * file; a PostgreSQL or MySQL project points at a server. Passwords are never
 * part of this description: they live in the OS keychain under
 * `credentialId`, so a `.graft` file can be committed and shared safely.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { basename } from "./paths";

export type DbEngine = "sqlite" | "postgres" | "mysql";
export type ServerEngine = Exclude<DbEngine, "sqlite">;

/** How a network connection negotiates TLS. */
export type SslMode = "disable" | "prefer" | "require";

export interface SqliteConnection {
  engine: "sqlite";
  /** Absolute path of the database file. */
  path: string;
}

/** A bastion host the server is reached through, with the system `ssh`
 *  client: the user's keys and agent authenticate, never a password. */
export interface SshTunnel {
  host: string;
  port: number;
  user: string;
}

export const DEFAULT_SSH_PORT = 22;

export interface ServerConnection {
  engine: ServerEngine;
  host: string;
  port: number;
  database: string;
  user: string;
  sslMode: SslMode;
  /** Keychain entry holding the password, when one was saved. */
  credentialId?: string;
  /** Set when the server is only reachable through an SSH bastion. */
  ssh?: SshTunnel;
}

export type DbConnection = SqliteConnection | ServerConnection;

export const ENGINE_LABEL: Record<DbEngine, string> = {
  sqlite: "SQLite",
  postgres: "PostgreSQL",
  mysql: "MySQL",
};

export const DEFAULT_PORT: Record<ServerEngine, number> = {
  postgres: 5432,
  mysql: 3306,
};

export const SSL_MODE_LABEL: Record<SslMode, string> = {
  disable: "Off",
  prefer: "If available",
  require: "Required",
};

export function isServerConnection(connection: DbConnection | null): connection is ServerConnection {
  return connection !== null && connection.engine !== "sqlite";
}

/** A server connection with sensible defaults, ready to be filled in. */
export function blankServerConnection(engine: ServerEngine): ServerConnection {
  return {
    engine,
    host: "localhost",
    port: DEFAULT_PORT[engine],
    database: "",
    user: engine === "postgres" ? "postgres" : "root",
    sslMode: "prefer",
  };
}

/** Short human label: the file name, or `user@host:port/database`, with
 *  ` via bastion` when tunnelled. */
export function describeConnection(connection: DbConnection | null): string {
  if (!connection) return "No database";
  if (connection.engine === "sqlite") return basename(connection.path);
  const target = `${connection.user}@${connection.host}:${connection.port}/${connection.database}`;
  return connection.ssh ? `${target} via ${connection.ssh.host}` : target;
}

/** Label that tells two databases apart: two SQLite files may share a name. */
export function describeTarget(connection: DbConnection): string {
  return connection.engine === "sqlite" ? connection.path : describeConnection(connection);
}

/** What is missing before a server connection can be tried, or null. */
export function findMissingServerField(connection: ServerConnection): string | null {
  if (!connection.host.trim()) return "Enter the server host.";
  if (!Number.isInteger(connection.port) || connection.port <= 0 || connection.port > 65535) {
    return "Enter a valid port (1–65535).";
  }
  if (!connection.database.trim()) return "Enter the database name.";
  if (!connection.user.trim()) return "Enter the user name.";
  if (connection.ssh) return findMissingSshField(connection.ssh);
  return null;
}

function findMissingSshField(ssh: SshTunnel): string | null {
  if (!ssh.host.trim()) return "Enter the SSH host.";
  if (!Number.isInteger(ssh.port) || ssh.port <= 0 || ssh.port > 65535) return "Enter a valid SSH port (1–65535).";
  if (!ssh.user.trim()) return "Enter the SSH user.";
  return null;
}

/** Files saved before v7 described the database with `dbType` + `dbPath`;
 *  only SQLite ever worked, so a path means a SQLite connection. */
export function connectionFromLegacyFields(dbPath: string | null | undefined): DbConnection | null {
  return dbPath ? { engine: "sqlite", path: dbPath } : null;
}

/** The bastion's host, compared case-insensitively; "" without a tunnel. */
function bastionHost(connection: ServerConnection): string {
  return connection.ssh?.host.trim().toLowerCase() ?? "";
}

/** Same server, database and user, reached through the same bastion (a
 *  private address behind two bastions is two servers): the password and TLS
 *  setting may differ. */
export function isSameServerTarget(first: ServerConnection, second: ServerConnection): boolean {
  return (
    first.engine === second.engine &&
    bastionHost(first) === bastionHost(second) &&
    first.host.trim().toLowerCase() === second.host.trim().toLowerCase() &&
    first.port === second.port &&
    first.database.trim() === second.database.trim() &&
    first.user.trim() === second.user.trim()
  );
}

/** Whether both reach the same database. */
export function isSameTarget(first: DbConnection, second: DbConnection): boolean {
  if (first.engine === "sqlite" || second.engine === "sqlite") {
    return first.engine === "sqlite" && second.engine === "sqlite" && first.path === second.path;
  }
  return isSameServerTarget(first, second);
}

/** A connection picked from the saved list shares its keychain entry with
 *  other projects. Once edited to point at another server, database or user,
 *  it must stop sharing it, or a newly typed password would overwrite theirs. */
export function detachCredentialIfRetargeted(
  edited: ServerConnection,
  picked: ServerConnection | null,
): ServerConnection {
  if (!picked || !edited.credentialId || isSameServerTarget(edited, picked)) return edited;
  return { ...edited, credentialId: undefined };
}
