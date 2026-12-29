/**
 * Undo / redo of canvas edits on the active page (see `../canvasHistory.ts`
 * for what counts as one). A step is taken once the canvas has been still
 * for a moment, so a drag is one step, not one per frame.
 */
import type { AnyNode } from "../canvasModel";
import type { SliceCreator } from "../graftState";
import { restoreStructure, structureSignature, type CanvasSnapshot } from "../canvasHistory";

export interface HistorySlice {
  canUndoCanvas: boolean;
  canRedoCanvas: boolean;
  undoCanvasChange: () => void;
  redoCanvasChange: () => void;
  /** Called on every change of the canvas, page or project (store
   *  subscription): records steps, and starts afresh on another page. */
  trackCanvasChange: (scope: string) => void;
  /** Add nodes to every remembered state, before they join the canvas: undoing
   *  the user's own edits then leaves them there. */
  exemptFromUndo: (nodes: AnyNode[]) => void;
}

/** Quiet time that closes a step: longer than the gaps inside a drag. */
export const CANVAS_STEP_DELAY_MS = 400;
const MAX_UNDO_STEPS = 50;

export const createHistorySlice: SliceCreator<HistorySlice> = (set, get) => {
  let past: CanvasSnapshot[] = [];
  let future: CanvasSnapshot[] = [];
  /** The canvas as of the last closed step, and its signature. */
  let settled: CanvasSnapshot = { nodes: [], edges: [] };
  let settledSignature = structureSignature(settled);
  /** Page and project the history belongs to. */
  let trackedScope = "";
  let pendingStep: ReturnType<typeof setTimeout> | null = null;
  let isRestoring = false;

  const current = (): CanvasSnapshot => ({ nodes: get().nodes, edges: get().edges });
  const publishAvailability = () => set({ canUndoCanvas: past.length > 0, canRedoCanvas: future.length > 0 });

  const settle = (snapshot: CanvasSnapshot) => {
    settled = snapshot;
    settledSignature = structureSignature(snapshot);
  };

  /** Close the step in progress, if the structure changed since the last one. */
  const closeStep = () => {
    if (pendingStep) clearTimeout(pendingStep);
    pendingStep = null;
    const now = current();
    if (structureSignature(now) !== settledSignature) {
      past = [...past, settled].slice(-MAX_UNDO_STEPS);
      future = [];
      publishAvailability();
    }
    // Typing since is not a step, but a node removed later comes back with it.
    settle(now);
  };

  const restore = (snapshot: CanvasSnapshot) => {
    const restored = restoreStructure(snapshot, current());
    isRestoring = true;
    set({ nodes: restored.nodes, edges: restored.edges });
    isRestoring = false;
    settle(restored);
    publishAvailability();
  };

  return {
    canUndoCanvas: false,
    canRedoCanvas: false,

    undoCanvasChange: () => {
      closeStep();
      const previous = past.pop();
      if (!previous) return;
      future = [...future, settled];
      restore(previous);
    },

    redoCanvasChange: () => {
      closeStep();
      const next = future.pop();
      if (!next) return;
      past = [...past, settled];
      restore(next);
    },

    exemptFromUndo: (nodes) => {
      const withNodes = (snapshot: CanvasSnapshot) => ({ ...snapshot, nodes: [...snapshot.nodes, ...nodes] });
      past = past.map(withNodes);
      future = future.map(withNodes);
      settle(withNodes(settled));
    },

    trackCanvasChange: (scope) => {
      if (isRestoring) return;
      if (scope !== trackedScope) {
        if (pendingStep) clearTimeout(pendingStep);
        pendingStep = null;
        trackedScope = scope;
        past = [];
        future = [];
        settle(current());
        publishAvailability();
        return;
      }
      if (pendingStep) clearTimeout(pendingStep);
      pendingStep = setTimeout(closeStep, CANVAS_STEP_DELAY_MS);
    },
  };
};
