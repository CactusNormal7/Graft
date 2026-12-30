/**
 * The single application store, assembled from the slices in `./slices/`.
 * Components select only what they render: `useGraftStore((s) => s.nodes)`.
 */
import { create } from "zustand";
import { setUnsavedChanges } from "../native";
import type { GraftState } from "./graftState";
import { createAccessSlice } from "./slices/accessSlice";
import { createAutoRefreshSlice } from "./slices/autoRefreshSlice";
import { createBlocksSlice } from "./slices/blocksSlice";
import { createClaudeAccessSlice } from "./slices/claudeAccessSlice";
import { createDataTransferSlice } from "./slices/dataTransferSlice";
import { createDatabasesSlice } from "./slices/databasesSlice";
import { createExecutionSlice } from "./slices/executionSlice";
import { createHistorySlice } from "./slices/historySlice";
import { createLinksSlice } from "./slices/linksSlice";
import { createPagesSlice } from "./slices/pagesSlice";
import { createProjectSlice } from "./slices/projectSlice";
import { createRowEditsSlice } from "./slices/rowEditsSlice";
import { createSnippetsSlice } from "./slices/snippetsSlice";
import { createUiSlice } from "./slices/uiSlice";
import { hasUnsavedChanges, isProjectTracked, unsavedWork } from "./unsavedChanges";

export type { GraftState } from "./graftState";
export type { AnyNode, GroupNode, LinkEdge, NoteNode, Page, ResultNode, SqlNode, TableNode } from "./canvasModel";
export { hasUnsavedChanges } from "./unsavedChanges";

export const useGraftStore = create<GraftState>()((...storeApi) => ({
  ...createDatabasesSlice(...storeApi),
  ...createProjectSlice(...storeApi),
  ...createPagesSlice(...storeApi),
  ...createBlocksSlice(...storeApi),
  ...createLinksSlice(...storeApi),
  ...createExecutionSlice(...storeApi),
  ...createSnippetsSlice(...storeApi),
  ...createDataTransferSlice(...storeApi),
  ...createUiSlice(...storeApi),
  ...createHistorySlice(...storeApi),
  ...createAutoRefreshSlice(...storeApi),
  ...createRowEditsSlice(...storeApi),
  ...createClaudeAccessSlice(...storeApi),
  ...createAccessSlice(...storeApi),
}));

// Canvas undo: every change of the canvas may end a step; another page or
// project starts a fresh history.
useGraftStore.subscribe((state, previous) => {
  const hasCanvasChanged =
    state.nodes !== previous.nodes ||
    state.edges !== previous.edges ||
    state.activePageId !== previous.activePageId ||
    state.projectPath !== previous.projectPath;
  if (hasCanvasChanged) state.trackCanvasChange(`${state.projectPath ?? ""}\u0000${state.activePageId}`);
});

// Keep the UI's `isDirty` flag in sync with the content. Debounced: a drag
// fires many changes per second, and serializing on each would be wasted work.
const DIRTY_CHECK_DELAY_MS = 250;
let pendingDirtyCheck: ReturnType<typeof setTimeout> | null = null;

/** Mirrored to the backend, which guards window close and app quit. Row
 *  changes count too: they are lost with the window, and never in the file. */
let isQuitGuarded = false;

function guardQuit(isGuarded: boolean) {
  if (isGuarded === isQuitGuarded) return;
  isQuitGuarded = isGuarded;
  setUnsavedChanges(isGuarded).catch((error) =>
    useGraftStore.getState().notify("error", "Could not sync the unsaved-changes guard.", String(error)),
  );
}

useGraftStore.subscribe((state, previous) => {
  const hasContentChanged =
    state.nodes !== previous.nodes ||
    state.edges !== previous.edges ||
    state.pages !== previous.pages ||
    state.snippets !== previous.snippets ||
    state.projectName !== previous.projectName ||
    state.connection !== previous.connection ||
    state.addedDatabases !== previous.addedDatabases;
  if (!hasContentChanged || !isProjectTracked()) return;
  if (pendingDirtyCheck) clearTimeout(pendingDirtyCheck);
  pendingDirtyCheck = setTimeout(() => {
    pendingDirtyCheck = null;
    const current = useGraftStore.getState();
    const isDirty = hasUnsavedChanges(current);
    if (isDirty !== current.isDirty) useGraftStore.setState({ isDirty });
    guardQuit(unsavedWork(current).length > 0);
  }, DIRTY_CHECK_DELAY_MS);
});

// Saving, opening or closing a project settles the guard without waiting for the check.
useGraftStore.subscribe((state, previous) => {
  if (state.isDirty === previous.isDirty && state.projectPath === previous.projectPath) return;
  guardQuit(unsavedWork(state).length > 0);
});

// Auto-save: write the project once its content has been still for a moment.
// Waiting for the dirty check above keeps a drag from saving on every frame.
const AUTO_SAVE_DELAY_MS = 1500;
let pendingAutoSave: ReturnType<typeof setTimeout> | null = null;

useGraftStore.subscribe((state, previous) => {
  const shouldSave = state.isAutoSaveEnabled && state.isDirty && state.projectPath !== null;
  const hasNewChange = state.isDirty !== previous.isDirty || state.nodes !== previous.nodes;
  if (shouldSave && !hasNewChange) return;
  if (pendingAutoSave) clearTimeout(pendingAutoSave);
  pendingAutoSave = null;
  if (!shouldSave) return;
  pendingAutoSave = setTimeout(() => {
    pendingAutoSave = null;
    void useGraftStore.getState().saveProject();
  }, AUTO_SAVE_DELAY_MS);
});
