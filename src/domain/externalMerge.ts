/**
 * Three-way merge of the SQL blocks Claude changed in the project file
 * (through graft-mcp) into the open project, so they show up at once without
 * discarding the user's unsaved edits.
 *
 *  - base:   the file as Graft last read or wrote it;
 *  - theirs: the file on disk now;
 *  - mine:   the open project's pages, maybe with unsaved edits.
 *
 * Only what graft-mcp does is merged: new SQL blocks, a block's SQL, title or
 * type, and the record of a run by Claude (which only graft-mcp writes).
 * Anything else that differs (pages, zones, links, favorites, connections), a
 * block both sides changed differently, a block they deleted or a block mine
 * deleted and theirs changed → null: the caller falls back to asking the user,
 * as for any outside change. If the user keeps mine, `keepClaudeRuns` still
 * takes the records of the runs: they tell what happened to a database.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { NotebookFile, NotebookNode, NotebookPage, SqlBlockData } from "../types";

/** A page of the open project, as far as merging goes. */
export interface MergePage<Node extends MergeNode> {
  id: string;
  nodes: Node[];
}

export interface MergeNode {
  id: string;
  type?: string;
  data: unknown;
}

/** What graft-mcp may change in a block. */
const EDITABLE_FIELDS = ["sql", "title", "blockType"] as const;
type EditableFields = Pick<SqlBlockData, (typeof EDITABLE_FIELDS)[number]>;

const isSqlBlock = (node: { type?: string }) => (node.type ?? "sqlBlock") === "sqlBlock";

/** `mine` with their block changes applied, or null when that can't be done
 *  safely. `toNode` turns a file node into a node of the open project. */
export function mergeExternalBlocks<Node extends MergeNode, Page extends MergePage<Node>>(
  base: NotebookFile,
  theirs: NotebookFile,
  mine: Page[],
  toNode: (node: NotebookNode) => Node,
): Page[] | null {
  if (!base.pages || !theirs.pages) return null;
  if (!isDeepEqual(withoutSqlBlocks(base), withoutSqlBlocks(theirs))) return null;
  const baseBlocks = sqlBlocksById(base.pages);
  const theirBlocks = sqlBlocksById(theirs.pages);
  const theyDeletedABlock = [...baseBlocks.keys()].some((id) => !theirBlocks.has(id));
  if (theyDeletedABlock) return null;
  // A page of theirs I deleted, unsaved: its blocks have nowhere to go.
  if (theirs.pages.some((page) => !mine.some((minePage) => minePage.id === page.id))) return null;

  const merged: Page[] = [];
  for (const page of mine) {
    const theirPage = theirs.pages.find((candidate) => candidate.id === page.id);
    const nodes = theirPage ? mergePageBlocks(page.nodes, theirPage, baseBlocks, toNode) : page.nodes;
    if (!nodes) return null;
    merged.push({ ...page, nodes });
  }
  return merged;
}

function mergePageBlocks<Node extends MergeNode>(
  mineNodes: Node[],
  theirPage: NotebookPage,
  baseBlocks: Map<string, NotebookNode>,
  toNode: (node: NotebookNode) => Node,
): Node[] | null {
  const nodes = [...mineNodes];
  for (const their of theirPage.nodes.filter(isSqlBlock)) {
    const baseNode = baseBlocks.get(their.id);
    const mineIndex = nodes.findIndex((node) => node.id === their.id);
    const mineNode = mineIndex === -1 ? undefined : nodes[mineIndex];
    if (!baseNode) {
      if (mineNode) return null; // the same id created on both sides
      nodes.push(toNode(their));
      continue;
    }
    const theirRun = runOf(their);
    if (!isDeepEqual(runOf(baseNode), theirRun)) {
      if (!mineNode) return null; // the record of a run I deleted
      nodes[mineIndex] = { ...mineNode, data: { ...(mineNode.data as object), claudeRun: theirRun } };
    }
    const theirFields = editableFields(their.data);
    if (sameFields(editableFields(baseNode.data), theirFields)) continue;
    if (!mineNode) return null; // they edited a block I deleted
    const mineFields = editableFields(mineNode.data);
    const bothChanged = !sameFields(editableFields(baseNode.data), mineFields);
    if (bothChanged && !sameFields(mineFields, theirFields)) return null;
    nodes[mineIndex] = { ...mineNode, data: { ...(nodes[mineIndex].data as object), ...theirFields } };
  }
  return nodes;
}

/** `mine` with the records of Claude's runs that are new or completed in
 *  `theirs`, whatever else differs. One whose page is gone goes to the first. */
export function keepClaudeRuns<Node extends MergeNode, Page extends MergePage<Node>>(
  base: NotebookFile,
  theirs: NotebookFile,
  mine: Page[],
  toNode: (node: NotebookNode) => Node,
): Page[] {
  const runBefore = new Map((base.pages ?? []).flatMap((page) => page.nodes.map((node) => [node.id, runOf(node)])));
  const pages = mine.map((page) => ({ ...page, nodes: [...page.nodes] }));
  for (const theirPage of theirs.pages ?? []) {
    for (const their of theirPage.nodes) {
      const claudeRun = runOf(their);
      if (!claudeRun || isDeepEqual(claudeRun, runBefore.get(their.id))) continue;
      const holder = pages.find((page) => page.nodes.some((node) => node.id === their.id));
      if (holder) {
        holder.nodes = holder.nodes.map((node) =>
          node.id === their.id ? { ...node, data: { ...(node.data as object), claudeRun } } : node,
        );
      } else {
        (pages.find((page) => page.id === theirPage.id) ?? pages[0]).nodes.push(toNode(their));
      }
    }
  }
  return pages;
}

const runOf = (node: MergeNode) => (node.data as Partial<SqlBlockData>).claudeRun;

function editableFields(data: unknown): EditableFields {
  const block = data as Partial<SqlBlockData>;
  return { sql: block.sql ?? "", title: block.title ?? "", blockType: block.blockType ?? "query" };
}

function sameFields(first: EditableFields, second: EditableFields): boolean {
  return EDITABLE_FIELDS.every((field) => first[field] === second[field]);
}

/** Everything but the SQL blocks, to check that nothing else changed. */
function withoutSqlBlocks(file: NotebookFile): unknown {
  return {
    ...file,
    pages: file.pages?.map((page) => ({ ...page, nodes: page.nodes.filter((node) => !isSqlBlock(node)) })),
  };
}

function sqlBlocksById(pages: NotebookPage[]): Map<string, NotebookNode> {
  return new Map(pages.flatMap((page) => page.nodes.filter(isSqlBlock).map((node) => [node.id, node] as const)));
}

/** Structural equality of JSON values, whatever the order of object keys:
 *  graft-mcp may not write them in the app's order. */
export function isDeepEqual(first: unknown, second: unknown): boolean {
  if (first === second) return true;
  if (typeof first !== "object" || typeof second !== "object" || first === null || second === null) return false;
  if (Array.isArray(first) !== Array.isArray(second)) return false;
  const firstEntries = Object.entries(first).filter(([, value]) => value !== undefined);
  const secondRecord = second as Record<string, unknown>;
  const secondKeyCount = Object.values(secondRecord).filter((value) => value !== undefined).length;
  return (
    firstEntries.length === secondKeyCount &&
    firstEntries.every(([key, value]) => isDeepEqual(value, secondRecord[key]))
  );
}
