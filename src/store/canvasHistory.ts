/**
 * Undo / redo for the canvas structure: blocks, notes, zones and tables
 * added, removed, moved, resized, renamed, regrouped, and the links between
 * them.
 *
 * Text is not part of it: a block's SQL and a note's text have their own
 * undo in their editor, and restoring the structure never takes back what
 * was typed since (nor a block's results). A removed node comes back as it
 * was when removed.
 *
 * Pure module: no React, no Zustand.
 */
import type { AnyNode, LinkEdge } from "./canvasModel";

export interface CanvasSnapshot {
  nodes: AnyNode[];
  edges: LinkEdge[];
}

/** Data that changes without being a canvas edit: kept as it is now when a
 *  snapshot is restored. */
const LIVE_DATA_FIELDS = [
  "sql",
  "text",
  "status",
  "result",
  "error",
  "errorRange",
  "history",
  "baseline",
  "rowEdits",
  "rowChanges",
  "claudeRun",
  "appliedMigration",
  "linkedResultId",
  "emitToBlock",
  "resultView",
  "chartConfig",
] as const;

/** Everything an undo step covers, as a comparable string. */
export function structureSignature({ nodes, edges }: CanvasSnapshot): string {
  const nodeShapes = nodes.map((node) => ({
    id: node.id,
    type: node.type,
    position: node.position,
    parentId: node.parentId,
    width: node.width,
    height: node.height,
    data: withoutLiveData(node.data),
  }));
  const edgeShapes = edges.map((edge) => ({ id: edge.id, label: edge.data?.label }));
  return JSON.stringify({ nodeShapes, edgeShapes });
}

function withoutLiveData(data: AnyNode["data"]): Record<string, unknown> {
  const structural: Record<string, unknown> = { ...data };
  for (const field of LIVE_DATA_FIELDS) delete structural[field];
  return structural;
}

/** The snapshot's structure with today's text and results for the nodes that
 *  still exist; selection is kept as it is now. */
export function restoreStructure(snapshot: CanvasSnapshot, current: CanvasSnapshot): CanvasSnapshot {
  const currentById = new Map(current.nodes.map((node) => [node.id, node]));
  const nodes = snapshot.nodes.map((node) => {
    const now = currentById.get(node.id);
    if (!now) return { ...node, selected: false };
    const liveData = Object.fromEntries(
      LIVE_DATA_FIELDS.filter((field) => field in now.data).map((field) => [field, now.data[field]]),
    );
    return { ...node, selected: now.selected, data: { ...node.data, ...liveData } } as AnyNode;
  });
  return { nodes, edges: snapshot.edges };
}
