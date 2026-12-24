/**
 * The databases a project works with. Every project has a main database (its
 * `connection`); it can add others, each with a name, and a block runs on the
 * one it points at (`databaseId`), the main one when it points at none. Like
 * the main connection, an added database never carries its password.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { DbConnection } from "./connections";

/** A database added to a project, besides its main one. */
export interface ProjectDatabase {
  id: string;
  name: string;
  connection: DbConnection;
}

/** How the main database is named wherever databases are listed. */
export const MAIN_DATABASE_NAME = "Main";

/** One entry of a database picker; `id` is null for the main database. */
export interface DatabaseChoice {
  id: string | null;
  name: string;
  connection: DbConnection;
}

/** The main database first, then the added ones in the order they were added. */
export function databaseChoices(main: DbConnection | null, added: ProjectDatabase[]): DatabaseChoice[] {
  const mainChoice: DatabaseChoice[] = main ? [{ id: null, name: MAIN_DATABASE_NAME, connection: main }] : [];
  return [...mainChoice, ...added.map(({ id, name, connection }) => ({ id, name, connection }))];
}

/** The connection a database id stands for: the main one for none, null when
 *  the id names a database the project no longer has. */
export function findDatabaseConnection(
  main: DbConnection | null,
  added: ProjectDatabase[],
  databaseId: string | null | undefined,
): DbConnection | null {
  if (!databaseId) return main;
  return added.find((database) => database.id === databaseId)?.connection ?? null;
}

/** The name shown for a database id; undefined when the project lost it. */
export function findDatabaseName(added: ProjectDatabase[], databaseId: string | null | undefined): string | undefined {
  if (!databaseId) return MAIN_DATABASE_NAME;
  return added.find((database) => database.id === databaseId)?.name;
}

/** `wanted`, trimmed, or with a number added when another database has that name. */
export function uniqueDatabaseName(added: ProjectDatabase[], wanted: string, exceptId?: string): string {
  const base = wanted.trim() || "Database";
  const takenNames = new Set([
    MAIN_DATABASE_NAME.toLowerCase(),
    ...added.filter((database) => database.id !== exceptId).map((database) => database.name.toLowerCase()),
  ]);
  if (!takenNames.has(base.toLowerCase())) return base;
  let suffix = 2;
  while (takenNames.has(`${base} ${suffix}`.toLowerCase())) suffix += 1;
  return `${base} ${suffix}`;
}
