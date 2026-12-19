/** Read-only views of the state shared by several slices. */
import type { DbEngine } from "../domain/connections";
import type { GraftState } from "./graftState";
import type { Page } from "./canvasModel";
import type { ProjectSnapshot } from "./notebookFormat";

/** All pages, with the active one refreshed from the working copy
 *  (`nodes` / `edges` hold the active page while it is being edited). */
export function pagesWithActiveCommitted(state: GraftState): Page[] {
  return state.pages.map((page) =>
    page.id === state.activePageId ? { ...page, nodes: state.nodes, edges: state.edges } : page,
  );
}

export function snapshotProject(state: GraftState): ProjectSnapshot {
  return {
    name: state.projectName ?? "untitled",
    connection: state.connection,
    dbSchema: state.dbSchema,
    snippets: state.snippets,
    pages: pagesWithActiveCommitted(state),
  };
}

/** Dialect for the SQL Graft generates. A project without a database falls
 *  back to SQLite, whose syntax is the most portable. */
export function sqlDialectOf(state: GraftState): DbEngine {
  return state.connection?.engine ?? "sqlite";
}
