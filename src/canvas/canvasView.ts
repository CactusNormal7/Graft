/**
 * The mounted canvas, for the store: whatever creates a node, it lands in the
 * middle of what is on screen, and the view follows when it has to. Going
 * through here rather than through each button is what no command can forget.
 */
import type { Point } from "../domain/canvasViewport";
import type { Size } from "../store/canvasModel";

export interface CanvasView {
  /** Where to put a new node so that it lands in the middle of the view. */
  newNodePosition: (size: Size) => Point;
  /** Bring these nodes on screen, unless all of them already are. */
  revealNodes: (ids: string[]) => void;
}

let mountedView: CanvasView | null = null;
let idsToReveal: string[] = [];

/** Answers how to unregister it. */
export function registerCanvasView(view: CanvasView): () => void {
  mountedView = view;
  return () => {
    if (mountedView === view) mountedView = null;
  };
}

/** Null when no canvas is shown. */
export function newNodePosition(size: Size): Point | null {
  return mountedView?.newNodePosition(size) ?? null;
}

/** Show what a command creates, all at once when it has finished: a command
 *  may add several nodes, or resize the one it has just added. */
export function revealWhenDone(ids: string[]) {
  if (idsToReveal.length === 0) {
    queueMicrotask(() => {
      const revealedIds = idsToReveal;
      idsToReveal = [];
      mountedView?.revealNodes(revealedIds);
    });
  }
  idsToReveal = [...idsToReveal, ...ids];
}
