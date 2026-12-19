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

/** Ask before discarding unsaved changes. Resolves to true to go ahead. */
export async function confirmDiscardChanges(state: GraftState): Promise<boolean> {
  if (!hasUnsavedChanges(state)) return true;
  const name = state.projectName ?? "The current project";
  return confirmDialog(
    "Unsaved changes",
    `"${name}" has unsaved changes that will be lost.`,
    "Discard changes",
  );
}
