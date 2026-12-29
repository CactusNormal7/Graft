/**
 * Server connections reused across projects, persisted in the webview's
 * localStorage. A connection is remembered as soon as it works, so the next
 * project on the same server is one click away. Passwords stay in the OS
 * keychain: an entry only carries the `credentialId` that points at one.
 */
import {
  describeConnection,
  isSameServerTarget,
  isServerConnection,
  type DbConnection,
  type ServerConnection,
} from "../domain/connections";
import { createId } from "./canvasModel";

export interface SavedConnection {
  id: string;
  connection: ServerConnection;
  /** What the user calls it, such as "Production". */
  name?: string;
  /** Changes on this server are confirmed before they run, and refused to Claude. */
  isProduction?: boolean;
  /** ISO timestamp of the last time a project used it. */
  lastUsedAt: string;
}

const STORAGE_KEY = "graft.savedConnections";
const MAX_SAVED_CONNECTIONS = 20;

export function loadSavedConnections(): SavedConnection[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? (JSON.parse(stored) as SavedConnection[]) : [];
  } catch {
    // A corrupt list is dropped: it only costs the user their shortcuts.
    return [];
  }
}

function persistSavedConnections(connections: SavedConnection[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(connections));
  } catch {
    // Storage unavailable: the list still works for this session.
  }
}

/** Move `connection` to the top of the list, replacing the entry for the
 *  same server, database and user, and persist the list. */
export function withSavedConnection(connections: SavedConnection[], connection: ServerConnection): SavedConnection[] {
  const existing = findSavedConnection(connections, connection);
  const others = connections.filter((saved) => saved !== existing);
  const entry: SavedConnection = {
    ...existing,
    id: existing?.id ?? createId("connection"),
    connection,
    lastUsedAt: new Date().toISOString(),
  };
  const next = withoutOldest([entry, ...others]);
  persistSavedConnections(next);
  return next;
}

/** The list cut to its longest length. A production mark is never dropped
 *  with an old entry: it still protects the server. */
function withoutOldest(connections: SavedConnection[]): SavedConnection[] {
  return connections.filter((saved, index) => index < MAX_SAVED_CONNECTIONS || saved.isProduction);
}

/** Forget an entry. Its keychain password is kept: projects may still use it. */
export function withoutSavedConnection(connections: SavedConnection[], id: string): SavedConnection[] {
  const next = connections.filter((saved) => saved.id !== id);
  persistSavedConnections(next);
  return next;
}

/** Name an entry; an empty name removes it. */
export function withSavedConnectionName(connections: SavedConnection[], id: string, name: string): SavedConnection[] {
  const trimmed = name.trim();
  const next = connections.map((saved) => (saved.id === id ? { ...saved, name: trimmed || undefined } : saved));
  persistSavedConnections(next);
  return next;
}

/** The entry for the same server, database and user as `connection`, if any. */
export function findSavedConnection(
  connections: SavedConnection[],
  connection: ServerConnection,
): SavedConnection | undefined {
  return connections.find((saved) => isSameServerTarget(saved.connection, connection));
}

/** Mark an entry as production, or not. */
export function withProductionFlag(
  connections: SavedConnection[],
  id: string,
  isProduction: boolean,
): SavedConnection[] {
  const next = connections.map((saved) =>
    saved.id === id ? { ...saved, isProduction: isProduction || undefined } : saved,
  );
  persistSavedConnections(next);
  return next;
}

export function productionServers(connections: SavedConnection[]): ServerConnection[] {
  return connections.filter((saved) => saved.isProduction).map((saved) => saved.connection);
}

/** The list with each of `servers` marked as production, added when it is not in it. */
export function withProductionServers(connections: SavedConnection[], servers: ServerConnection[]): SavedConnection[] {
  const unmarked = servers.filter((server) => !isProductionConnection(connections, server));
  if (unmarked.length === 0) return connections;
  const isUnmarked = (saved: SavedConnection) =>
    unmarked.some((server) => isSameServerTarget(server, saved.connection));
  const missing = unmarked.filter((server) => !findSavedConnection(connections, server));
  const next: SavedConnection[] = [
    ...connections.map((saved) => (isUnmarked(saved) ? { ...saved, isProduction: true } : saved)),
    ...missing.map((connection) => ({
      id: createId("connection"),
      connection,
      isProduction: true,
      lastUsedAt: new Date().toISOString(),
    })),
  ];
  persistSavedConnections(next);
  return next;
}

/** The saved connections a project's schema can be compared with: same
 *  engine, another database. */
export function comparableSavedConnections(
  connections: SavedConnection[],
  current: DbConnection | null,
): SavedConnection[] {
  if (!isServerConnection(current)) return [];
  return connections.filter(
    (saved) => saved.connection.engine === current.engine && !isSameServerTarget(saved.connection, current),
  );
}

/** What a saved connection is called in messages: its name, else its target. */
export function savedConnectionLabel(saved: SavedConnection): string {
  return saved.name ?? describeConnection(saved.connection);
}

/** True when `connection` targets a server the user marked as production. */
export function isProductionConnection(connections: SavedConnection[], connection: DbConnection | null): boolean {
  if (!isServerConnection(connection)) return false;
  return findSavedConnection(connections, connection)?.isProduction === true;
}
