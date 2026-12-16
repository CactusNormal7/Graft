/** Read-only views of the state shared by several slices. */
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
    dbType: state.dbType,
    dbPath: state.dbPath,
    dbSchema: state.dbSchema,
    snippets: state.snippets,
    pages: pagesWithActiveCommitted(state),
  };
}
