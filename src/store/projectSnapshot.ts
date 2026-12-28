/** Read-only views of the state shared by several slices. */
import type { DbConnection, DbEngine } from "../domain/connections";
import { findDatabaseConnection } from "../domain/projectDatabases";
import type { SqlBlockData } from "../types";
import type { GraftState } from "./graftState";
import type { AnyNode, Page } from "./canvasModel";
import type { ProjectSnapshot } from "./notebookFormat";

/** All pages, with the active one refreshed from the working copy
 *  (`nodes` / `edges` hold the active page while it is being edited). */
export function pagesWithActiveCommitted(state: GraftState): Page[] {
  return state.pages.map((page) =>
    page.id === state.activePageId ? { ...page, nodes: state.nodes, edges: state.edges } : page,
  );
}

/** `change` applied to the nodes of every page. */
export function withChangedNodes(
  state: GraftState,
  change: (nodes: AnyNode[]) => AnyNode[],
): Pick<GraftState, "nodes" | "pages"> {
  return {
    nodes: change(state.nodes),
    pages: state.pages.map((page) => ({ ...page, nodes: change(page.nodes) })),
  };
}

export function snapshotProject(state: GraftState): ProjectSnapshot {
  return {
    name: state.projectName ?? "untitled",
    connection: state.connection,
    addedDatabases: state.addedDatabases,
    // The file caches the main database's structure, whichever one is explored.
    dbSchema: state.activeDatabaseId ? state.mainDbSchema : state.dbSchema,
    snippets: state.snippets,
    pages: pagesWithActiveCommitted(state),
  };
}

/** The database the explorer shows, and new blocks run on. */
export function activeConnection(state: GraftState): DbConnection | null {
  return findDatabaseConnection(state.connection, state.addedDatabases, state.activeDatabaseId);
}

/** The database a block runs on; null when the project has none or lost it. */
export function connectionOfBlock(state: GraftState, block: Pick<SqlBlockData, "databaseId">): DbConnection | null {
  return findDatabaseConnection(state.connection, state.addedDatabases, block.databaseId);
}

/** Whether a block runs on the database the explorer shows, whose structure
 *  completion and table checks know. */
export function isOnActiveDatabase(state: GraftState, block: Pick<SqlBlockData, "databaseId">): boolean {
  return (block.databaseId ?? null) === state.activeDatabaseId;
}

/** Dialect for the SQL Graft generates from the explorer: the explored
 *  database's. Without a database, SQLite, whose syntax is the most portable. */
export function sqlDialectOf(state: GraftState): DbEngine {
  return activeConnection(state)?.engine ?? "sqlite";
}

/** Dialect of a block's own SQL: its database's. */
export function dialectOfBlock(state: GraftState, block: Pick<SqlBlockData, "databaseId">): DbEngine {
  return connectionOfBlock(state, block)?.engine ?? "sqlite";
}
