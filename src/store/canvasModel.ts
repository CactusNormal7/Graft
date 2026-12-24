/**
 * The canvas data model: node and link types as React Flow sees them, default
 * sizes, and the small immutable helpers every store slice shares.
 */
import type { Edge, Node } from "@xyflow/react";
import type { Rectangle } from "../domain/canvasViewport";
import type { LinkData, LinkKind } from "../domain/links";
import type { RunCondition } from "../domain/runConditions";
import { makeLinkId } from "../domain/links";
import { estimatedTableHeight } from "../domain/schemaDiagram";
import type {
  BlockType,
  GroupBlockData,
  NoteBlockData,
  QueryResult,
  ResultBlockData,
  SqlBlockData,
  TableInfo,
  TableNodeData,
} from "../types";

export type SqlNode = Node<SqlBlockData, "sqlBlock">;
export type ResultNode = Node<ResultBlockData, "resultBlock">;
export type GroupNode = Node<GroupBlockData, "group">;
export type NoteNode = Node<NoteBlockData, "note">;
export type TableNode = Node<TableNodeData, "table">;
export type AnyNode = SqlNode | ResultNode | GroupNode | NoteNode | TableNode;

export type LinkEdge = Edge<LinkData, "link">;

/** A page (Excel-like sheet): its own canvas of nodes and links. */
export interface Page {
  id: string;
  name: string;
  nodes: AnyNode[];
  edges: LinkEdge[];
}

export const isSqlNode = (node: AnyNode): node is SqlNode => node.type === "sqlBlock";
export const isResultNode = (node: AnyNode): node is ResultNode => node.type === "resultBlock";
export const isGroupNode = (node: AnyNode): node is GroupNode => node.type === "group";
export const isNoteNode = (node: AnyNode): node is NoteNode => node.type === "note";
export const isTableNode = (node: AnyNode): node is TableNode => node.type === "table";

/** Explicit default sizes, so a wide result or a long script scrolls inside
 *  its block instead of stretching it across the canvas. */
export const BLOCK_SIZE = { width: 520, height: 300 } as const;
export const RESULT_BLOCK_SIZE = { width: 640, height: 360 } as const;
export const GROUP_SIZE = { width: 480, height: 340 } as const;
export const NOTE_SIZE = { width: 280, height: 180 } as const;
/** A collapsed block shows its header only (see `.block-header`), borders included. */
const COLLAPSED_BLOCK_HEIGHT = 44;

/** A note opened with a written text (a report): wider, and tall enough for
 *  its lines up to a cap, past which it scrolls. A rough estimate from the
 *  note's 11 px font: at most 68 characters per line, 16.5 px per line. */
const TEXT_NOTE_WIDTH = 480;
const TEXT_NOTE_CHARACTERS_PER_LINE = 68;
const TEXT_NOTE_LINE_HEIGHT = 16.5;
const TEXT_NOTE_CHROME_HEIGHT = 48;
const TEXT_NOTE_MAX_HEIGHT = 520;

export function noteSizeForText(text: string): { width: number; height: number } {
  const visualLines = text
    .split("\n")
    .reduce((count, line) => count + Math.max(1, Math.ceil(line.length / TEXT_NOTE_CHARACTERS_PER_LINE)), 0);
  const height = TEXT_NOTE_CHROME_HEIGHT + visualLines * TEXT_NOTE_LINE_HEIGHT;
  return {
    width: TEXT_NOTE_WIDTH,
    height: Math.round(Math.min(TEXT_NOTE_MAX_HEIGHT, Math.max(NOTE_SIZE.height, height))),
  };
}

/** Horizontal gap between a SQL block and its spawned result block. */
export const RESULT_BLOCK_OFFSET = 60;
const GRID_GAP = 40;
const GRID_COLUMNS = 4;
const GRID_ORIGIN = 80;

export const GROUP_COLORS = ["#6ea8fe", "#4ade80", "#fbbf74", "#f0819b", "#c9a8ff", "#5eead4"];

export const DEFAULT_SQL: Record<BlockType, string> = {
  query: "SELECT 1 AS hello;",
  migration: "-- migration\nCREATE TABLE example (\n  id INTEGER PRIMARY KEY,\n  name TEXT NOT NULL\n);",
  procedure: "-- stored procedure",
  trigger: "-- trigger",
  view: "CREATE VIEW v_example AS\nSELECT 1 AS value;",
  script: "-- script",
};

let idSequence = 0;
/** Unique id for a node or page created in this session. */
export function createId(prefix: string): string {
  idSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSequence}`;
}

/** Grid spot for the n-th node (4 columns, then wrap), so new blocks never overlap. */
export function gridPosition(index: number): { x: number; y: number } {
  return {
    x: GRID_ORIGIN + (index % GRID_COLUMNS) * (BLOCK_SIZE.width + GRID_GAP),
    y: GRID_ORIGIN + Math.floor(index / GRID_COLUMNS) * (BLOCK_SIZE.height + GRID_GAP),
  };
}

export function createSqlNode(
  position: { x: number; y: number },
  fields: Pick<SqlBlockData, "title" | "blockType" | "sql" | "databaseId">,
): SqlNode {
  return {
    id: createId("block"),
    type: "sqlBlock",
    position,
    width: BLOCK_SIZE.width,
    height: BLOCK_SIZE.height,
    data: {
      ...fields,
      status: "idle",
      result: null,
      error: null,
      width: BLOCK_SIZE.width,
      height: BLOCK_SIZE.height,
    },
  };
}

export function createLink(
  kind: LinkKind,
  source: string,
  target: string,
  label?: string,
  condition?: RunCondition,
): LinkEdge {
  return {
    id: makeLinkId(kind, source, target),
    type: "link",
    source,
    target,
    // Result links follow their block; only the block's own menu removes them.
    deletable: kind === "flow",
    data: { kind, ...(label ? { label } : {}), ...(condition ? { condition } : {}) },
  };
}

/** Immutably patch the data of one node. */
export function patchNodeData(
  nodes: AnyNode[],
  id: string,
  patch: Record<string, unknown>,
): AnyNode[] {
  return nodes.map((node) =>
    node.id === id ? ({ ...node, data: { ...node.data, ...patch } } as AnyNode) : node,
  );
}

/** `id` selected and nothing else; nodes already right keep their identity,
 *  so they do not render again. */
export function selectOnly(nodes: AnyNode[], id: string): AnyNode[] {
  return nodes.map((node) => {
    const isSelected = node.id === id;
    return (node.selected ?? false) === isSelected ? node : { ...node, selected: isSelected };
  });
}

/** React Flow requires a parent to precede its children; it also makes
 *  groups render behind blocks. */
export function sortGroupsFirst(nodes: AnyNode[]): AnyNode[] {
  const groups = nodes.filter(isGroupNode);
  if (groups.length === 0) return nodes;
  return [...groups, ...nodes.filter((node) => !isGroupNode(node))];
}

/** Absolute canvas position of a node (children of a group store a relative one). */
export function absolutePosition(node: AnyNode, nodes: AnyNode[]): { x: number; y: number } {
  if (!node.parentId) return node.position;
  const parent = nodes.find((candidate) => candidate.id === node.parentId);
  if (!parent) return node.position;
  const parentPosition = absolutePosition(parent, nodes);
  return { x: node.position.x + parentPosition.x, y: node.position.y + parentPosition.y };
}

/** SQL blocks of a page in reading order (top to bottom, then left to right),
 *  the tie-break order for chain runs. */
export function sqlBlocksInReadingOrder(nodes: AnyNode[]): SqlNode[] {
  const ROW_TOLERANCE = 40;
  return nodes
    .filter(isSqlNode)
    .map((node) => ({ node, position: absolutePosition(node, nodes) }))
    .sort((a, b) => {
      const sameRow = Math.abs(a.position.y - b.position.y) < ROW_TOLERANCE;
      return sameRow ? a.position.x - b.position.x : a.position.y - b.position.y;
    })
    .map(({ node }) => node);
}

/** The result displayed for a block: its own, or its result block's. */
export function displayedResult(
  nodes: AnyNode[],
  blockId: string,
): { title: string; result: QueryResult | null } | null {
  const node = nodes.find((candidate) => candidate.id === blockId);
  if (!node) return null;
  if (isResultNode(node)) return { title: node.data.sourceTitle, result: node.data.result };
  if (!isSqlNode(node)) return null;
  const resultBlock = node.data.linkedResultId
    ? nodes.find((candidate) => candidate.id === node.data.linkedResultId)
    : undefined;
  const result = resultBlock && isResultNode(resultBlock) ? resultBlock.data.result : node.data.result;
  return { title: node.data.title, result };
}

/** True when `node` is one of several selected nodes: its right-click then
 *  offers to arrange the selection rather than its own menu. */
export function isInMultiSelection(nodes: AnyNode[], nodeId: string): boolean {
  const selected = nodes.filter((node) => node.selected);
  return selected.length > 1 && selected.some((node) => node.id === nodeId);
}

export type ReadingDirection = "next" | "previous";

/** The SQL block before or after `currentId` in reading order. Without a
 *  current block, the first (or last) one; past either end, none. */
export function adjacentSqlBlock(
  nodes: AnyNode[],
  currentId: string | null,
  direction: ReadingDirection,
): SqlNode | undefined {
  const ordered = sqlBlocksInReadingOrder(nodes);
  const index = ordered.findIndex((node) => node.id === currentId);
  if (index === -1) return direction === "next" ? ordered[0] : ordered[ordered.length - 1];
  return ordered[direction === "next" ? index + 1 : index - 1];
}

export interface Size {
  width: number;
  height: number;
}

/** Size of a block as drawn: React Flow's value, else the one saved in its data. */
export function nodeSize(node: AnyNode): Size {
  return {
    width: node.width ?? node.measured?.width ?? node.data.width ?? BLOCK_SIZE.width,
    height: node.height ?? node.measured?.height ?? (node.data.height as number | undefined) ?? BLOCK_SIZE.height,
  };
}

/** Height of a node that takes the height of its content, before it is drawn. */
function naturalHeight(node: AnyNode, tables: TableInfo[]): number | undefined {
  if (isSqlNode(node) && node.data.collapsed) return COLLAPSED_BLOCK_HEIGHT;
  if (!isTableNode(node)) return undefined;
  const table = tables.find((candidate) => candidate.name === node.data.table);
  return table && estimatedTableHeight(table);
}

/** Where a node is drawn on the canvas, known even before its first render. */
export function nodeArea(node: AnyNode, nodes: AnyNode[], tables: TableInfo[]): Rectangle {
  const { width, height } = nodeSize(node);
  const isHeightKnown = node.height !== undefined || node.measured?.height !== undefined;
  return {
    ...absolutePosition(node, nodes),
    width,
    height: isHeightKnown ? height : (naturalHeight(node, tables) ?? height),
  };
}

/** Slide `desired` down past every block its rectangle would cover, so a block
 *  opened beside another lands in the first clear spot of that column. */
export function findClearSpot(desired: { x: number; y: number }, size: Size, nodes: AnyNode[]) {
  const GAP = 40;
  const MAX_ATTEMPTS = 50;
  const blocks = nodes
    .filter((node) => !isGroupNode(node))
    .map((node) => ({ ...absolutePosition(node, nodes), ...nodeSize(node) }));
  let candidate = desired;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const area = { ...candidate, ...size };
    const blocker = blocks.find((block) => rectanglesOverlap(block, area));
    if (!blocker) return candidate;
    candidate = { x: candidate.x, y: blocker.y + blocker.height + GAP };
  }
  return candidate;
}

function rectanglesOverlap(a: Rectangle, b: Rectangle): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

