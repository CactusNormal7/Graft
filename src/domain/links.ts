/**
 * Links between canvas blocks — what they mean and which ones are allowed.
 *
 * Three kinds of link exist, and each one says something different:
 *
 *  - `flow`       — drawn by the user: "run the target after the source".
 *                   Drives "Run chain", "Run up to here" and "Run all" ordering.
 *  - `result`     — created by Graft between a SQL block and the companion
 *                   block that displays its result. Never drawn by hand.
 *  - `dependency` — derived from the SQL itself: the target reads an object
 *                   (table, view…) that the source creates. Never stored; it is
 *                   recomputed from the blocks' SQL (see `dependencies.ts`).
 *  - `reference`  — a foreign key between two tables of a schema diagram,
 *                   from the referencing table. Never stored; read from the
 *                   introspected schema (see `schemaDiagram.ts`).
 *
 * Pure module: no React, no store, no Tauri.
 */

import type { RunCondition } from "./runConditions";

export type LinkKind = "flow" | "result" | "dependency" | "reference";

/** Data carried by every link (React Flow edge `data`). */
export interface LinkData {
  kind: LinkKind;
  /** Optional caption shown on the link (flow), or the shared object names
   *  (dependency). */
  label?: string;
  /** Flow links: run the target only if the source returned rows, or none
   *  (see `runConditions.ts`). Absent: always. */
  condition?: RunCondition;
  [key: string]: unknown;
}

/** The minimum a link needs for graph computations. */
export interface LinkEnds {
  source: string;
  target: string;
  kind: LinkKind;
}

/** Why a connection attempt is refused, in words shown to the user. */
export type LinkCheck = { isAllowed: true } | { isAllowed: false; reason: string };

/** Ids of blocks that can take part in a flow link (SQL blocks only). */
export type LinkableBlocks = ReadonlySet<string>;

export function makeLinkId(kind: LinkKind, source: string, target: string): string {
  return `${kind}:${source}->${target}`;
}

function flowSuccessors(links: readonly LinkEnds[]): Map<string, string[]> {
  const successors = new Map<string, string[]>();
  for (const link of links) {
    if (link.kind !== "flow") continue;
    const list = successors.get(link.source) ?? [];
    list.push(link.target);
    successors.set(link.source, list);
  }
  return successors;
}

function flowPredecessors(links: readonly LinkEnds[]): Map<string, string[]> {
  const predecessors = new Map<string, string[]>();
  for (const link of links) {
    if (link.kind !== "flow") continue;
    const list = predecessors.get(link.target) ?? [];
    list.push(link.source);
    predecessors.set(link.target, list);
  }
  return predecessors;
}

/** Every block reachable from `startId` through `neighbors`, `startId` included. */
function collectReachable(startId: string, neighbors: Map<string, string[]>): Set<string> {
  const reached = new Set<string>([startId]);
  const pending = [startId];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const next of neighbors.get(current) ?? []) {
      if (reached.has(next)) continue;
      reached.add(next);
      pending.push(next);
    }
  }
  return reached;
}

/** The block itself plus every block that runs after it through flow links. */
export function findDownstreamBlocks(startId: string, links: readonly LinkEnds[]): Set<string> {
  return collectReachable(startId, flowSuccessors(links));
}

/** The block itself plus every block that must run before it through flow links. */
export function findUpstreamBlocks(startId: string, links: readonly LinkEnds[]): Set<string> {
  return collectReachable(startId, flowPredecessors(links));
}

/** Decide whether a new flow link `source → target` may be drawn. */
export function checkFlowLink(
  source: string,
  target: string,
  links: readonly LinkEnds[],
  linkableBlocks: LinkableBlocks,
): LinkCheck {
  if (source === target) {
    return { isAllowed: false, reason: "A block can't be linked to itself." };
  }
  if (!linkableBlocks.has(source) || !linkableBlocks.has(target)) {
    return { isAllowed: false, reason: "Only SQL blocks can be linked." };
  }
  const isDuplicate = links.some(
    (link) => link.kind === "flow" && link.source === source && link.target === target,
  );
  if (isDuplicate) {
    return { isAllowed: false, reason: "These blocks are already linked." };
  }
  if (findDownstreamBlocks(target, links).has(source)) {
    return {
      isAllowed: false,
      reason: "This link would create a loop: the source already runs after the target.",
    };
  }
  return { isAllowed: true };
}

/**
 * Order blocks so that every flow link's source runs before its target.
 *
 * `blockIds` gives the tie-break order (typically reading order on the canvas):
 * among blocks whose predecessors have all run, the earliest in `blockIds`
 * goes first. Links touching blocks outside `blockIds` are ignored, so the
 * same function orders a whole page or just a chain.
 */
export function orderForExecution(blockIds: readonly string[], links: readonly LinkEnds[]): string[] {
  const included = new Set(blockIds);
  const rank = new Map(blockIds.map((id, index) => [id, index]));
  const remainingPredecessors = new Map(blockIds.map((id) => [id, 0]));
  const successors = new Map<string, string[]>();

  for (const link of links) {
    if (link.kind !== "flow" || !included.has(link.source) || !included.has(link.target)) continue;
    remainingPredecessors.set(link.target, remainingPredecessors.get(link.target)! + 1);
    successors.set(link.source, [...(successors.get(link.source) ?? []), link.target]);
  }

  const byRank = (a: string, b: string) => rank.get(a)! - rank.get(b)!;
  const ready = blockIds.filter((id) => remainingPredecessors.get(id) === 0);
  const ordered: string[] = [];

  while (ready.length > 0) {
    ready.sort(byRank);
    const next = ready.shift()!;
    ordered.push(next);
    for (const successor of successors.get(next) ?? []) {
      const left = remainingPredecessors.get(successor)! - 1;
      remainingPredecessors.set(successor, left);
      if (left === 0) ready.push(successor);
    }
  }

  // Flow links are kept acyclic, but a hand-edited file could still contain a
  // loop: run the blocks caught in it last rather than silently dropping them.
  const leftovers = blockIds.filter((id) => !ordered.includes(id));
  return [...ordered, ...leftovers];
}

/** A flow link as merging sees it: its ends and its caption. */
export interface FlowLinkEnds {
  source: string;
  target: string;
  label?: string;
  condition?: RunCondition;
}

/**
 * Flow links once the `absorbedIds` blocks are merged into `keptId`: links
 * between merged blocks disappear, links to the outside now start or end at
 * `keptId`. A rewired link that would repeat another or close a loop is
 * dropped.
 */
export function rewireFlowLinksForMerge(
  links: readonly FlowLinkEnds[],
  keptId: string,
  absorbedIds: ReadonlySet<string>,
): FlowLinkEnds[] {
  const isMerged = (id: string) => id === keptId || absorbedIds.has(id);
  const touchesAbsorbed = (link: FlowLinkEnds) => absorbedIds.has(link.source) || absorbedIds.has(link.target);
  const rewired = links.filter((link) => !touchesAbsorbed(link));
  const asEnds = () => rewired.map((link) => ({ ...link, kind: "flow" as const }));

  for (const link of links.filter(touchesAbsorbed)) {
    if (isMerged(link.source) && isMerged(link.target)) continue;
    const source = absorbedIds.has(link.source) ? keptId : link.source;
    const target = absorbedIds.has(link.target) ? keptId : link.target;
    const isDuplicate = rewired.some((existing) => existing.source === source && existing.target === target);
    if (isDuplicate || findDownstreamBlocks(target, asEnds()).has(source)) continue;
    rewired.push({ ...link, source, target });
  }
  return rewired;
}
