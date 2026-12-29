/**
 * Copying canvas nodes and pasting them elsewhere, on another page or in
 * another project of the same session. What is copied is the structure and
 * the SQL: results, applied-migration marks and the records of Claude's runs
 * stay behind, and only
 * execution links between copied blocks come along.
 *
 * Pure module: no React, no Zustand.
 */
import {
  absolutePosition,
  createId,
  createLink,
  isGroupNode,
  isResultNode,
  isSqlNode,
  type AnyNode,
  type LinkEdge,
} from "./canvasModel";
import type { RunCondition } from "../domain/runConditions";

export interface CanvasClipboard {
  /** Zones first, children with positions relative to a copied zone. */
  nodes: AnyNode[];
  /** Execution links between copied blocks. */
  links: { source: string; target: string; label?: string; condition?: RunCondition }[];
}

/** The selected nodes (a zone brings its children), without their results.
 *  Null when nothing copyable is selected. */
export function copyNodes(
  nodes: AnyNode[],
  edges: LinkEdge[],
  selectedIds: ReadonlySet<string>,
): CanvasClipboard | null {
  const selectedZoneIds = new Set(
    nodes.filter((node) => isGroupNode(node) && selectedIds.has(node.id)).map((node) => node.id),
  );
  const copied = nodes.filter(
    (node) => !isResultNode(node) && (selectedIds.has(node.id) || selectedZoneIds.has(node.parentId ?? "")),
  );
  if (copied.length === 0) return null;
  const copiedIds = new Set(copied.map((node) => node.id));

  const clipboardNodes = copied.map((node): AnyNode => {
    const keepsParent = node.parentId !== undefined && copiedIds.has(node.parentId);
    const position = keepsParent ? node.position : absolutePosition(node, nodes);
    const data = isSqlNode(node) ? withoutRunState(node.data) : node.data;
    return { ...node, position, parentId: keepsParent ? node.parentId : undefined, selected: false, data } as AnyNode;
  });
  const links = edges
    .filter((edge) => edge.data?.kind === "flow" && copiedIds.has(edge.source) && copiedIds.has(edge.target))
    .map((edge) => ({
      source: edge.source,
      target: edge.target,
      label: edge.data?.label,
      condition: edge.data?.condition,
    }));
  return { nodes: clipboardNodes, links };
}

function withoutRunState(data: AnyNode["data"]): AnyNode["data"] {
  const { errorRange, history, baseline, rowEdits, appliedMigration, claudeRun, ...kept } = data;
  return { ...kept, status: "idle", result: null, error: null, linkedResultId: null };
}

/** Fresh copies of the clipboard's nodes, moved by `offset`, selected, and
 *  their links. Children keep their place in their zone. */
export function pasteNodes(
  clipboard: CanvasClipboard,
  offset: { x: number; y: number },
): { nodes: AnyNode[]; edges: LinkEdge[] } {
  const newIdOf = new Map(clipboard.nodes.map((node) => [node.id, createId(isSqlNode(node) ? "block" : node.type)]));
  const nodes = clipboard.nodes.map((node): AnyNode => {
    const parentId = node.parentId ? newIdOf.get(node.parentId) : undefined;
    const position = parentId ? node.position : { x: node.position.x + offset.x, y: node.position.y + offset.y };
    return { ...node, id: newIdOf.get(node.id)!, parentId, position, selected: true } as AnyNode;
  });
  const edges = clipboard.links.map((link) =>
    createLink("flow", newIdOf.get(link.source)!, newIdOf.get(link.target)!, link.label, link.condition),
  );
  return { nodes, edges };
}
