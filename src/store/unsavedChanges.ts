/**
 * Unsaved-changes tracking. The project is "dirty" when what would be written
 * to disk differs from what was last saved or opened. Comparing serialized
 * content (rather than flagging every action) ignores everything the file
 * doesn't store: run results, execution status, selection, the viewport. The
 * cached database schema is excluded too: it mirrors the database, it isn't a
 * user edit.
 */
import { confirmDialog } from "../native";
import type { GraftState } from "./graftState";
import { serializeProject } from "./notebookFormat";
import { countRowEditsInProject, pendingChangesText } from "./pendingRowEdits";
import { snapshotProject } from "./projectSnapshot";

/** Serialized content as last saved/opened; null while no project is open. */
let savedFingerprint: string | null = null;

function fingerprint(state: GraftState): string {
  return JSON.stringify({ ...serializeProject(snapshotProject(state)), dbSchema: undefined });
}

export function hasUnsavedChanges(state: GraftState): boolean {
  return savedFingerprint !== null && fingerprint(state) !== savedFingerprint;
}

export function isProjectTracked(): boolean {
  return savedFingerprint !== null;
}

export function markProjectSaved(state: GraftState) {
  savedFingerprint = fingerprint(state);
}

export function stopTrackingProject() {
  savedFingerprint = null;
}

/** What leaving or reloading the project would lose, as a list of words to put
 *  in a question: unsaved edits, and row changes the file never holds. */
export function unsavedWork(state: GraftState): string[] {
  const rowEditCount = countRowEditsInProject(state);
  return [
    ...(hasUnsavedChanges(state) ? ["unsaved changes"] : []),
    ...(rowEditCount > 0 ? [pendingChangesText(rowEditCount)] : []),
  ];
}

/** Ask before discarding unsaved work. Resolves to true to go ahead. */
export async function confirmDiscardChanges(state: GraftState): Promise<boolean> {
  const lostWork = unsavedWork(state);
  if (lostWork.length === 0) return true;
  const name = state.projectName ?? "The current project";
  return confirmDialog(
    "Unsaved changes",
    `"${name}" has ${lostWork.join(" and ")} that will be lost.`,
    "Discard changes",
  );
}
