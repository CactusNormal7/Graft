/**
 * Conversion between the in-memory project and the on-disk `.graft` file
 * (plain JSON, Git-diff-friendly). Reading accepts every past version; writing
 * always produces the current one.
 */
import { connectionFromLegacyFields, type DbConnection } from "../domain/connections";
import type { ProjectDatabase } from "../domain/projectDatabases";
import type {
  DbSchema,
  GroupBlockData,
  NotebookEdge,
  NotebookFile,
  NotebookNode,
  NoteBlockData,
  ResultBlockData,
  Snippet,
  SqlBlockData,
} from "../types";
import {
  BLOCK_SIZE,
  GROUP_SIZE,
  NOTE_SIZE,
  RESULT_BLOCK_SIZE,
  createId,
  createLink,
  isResultNode,
  isSqlNode,
  sortGroupsFirst,
  type AnyNode,
  type LinkEdge,
  type Page,
} from "./canvasModel";
import { TABLE_NODE_WIDTH } from "../domain/schemaDiagram";

export const CURRENT_FILE_VERSION = 8;

/** Everything a project file stores. */
export interface ProjectSnapshot {
  name: string;
  connection: DbConnection | null;
  /** Databases added besides the main one. */
  addedDatabases: ProjectDatabase[];
  /** The main database's structure. */
  dbSchema: DbSchema;
  snippets: Snippet[];
  pages: Page[];
}

/** Execution state is transient: dropping it keeps saved files diff-friendly. */
function withoutExecutionState(data: AnyNode["data"]) {
  const { errorRange, history, baseline, rowEdits, ...persisted } = data;
  return { ...persisted, status: "idle", result: null, error: null };
}

function serializeNodes(nodes: AnyNode[]): NotebookNode[] {
  return nodes.map((node) => ({
    id: node.id,
    type: node.type,
    position: node.position,
    ...(node.parentId ? { parentId: node.parentId } : {}),
    data: isSqlNode(node) || isResultNode(node) ? withoutExecutionState(node.data) : node.data,
  })) as NotebookNode[];
}

function serializeEdges(edges: LinkEdge[]): NotebookEdge[] {
  return edges
    .filter((edge) => edge.data?.kind === "flow" || edge.data?.kind === "result")
    .map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      kind: edge.data!.kind as "flow" | "result",
      ...(edge.data?.label ? { label: edge.data.label } : {}),
      ...(edge.data?.condition ? { condition: edge.data.condition } : {}),
    }));
}

export function serializeProject(project: ProjectSnapshot): NotebookFile {
  return {
    version: CURRENT_FILE_VERSION,
    name: project.name,
    connection: project.connection,
    // Left out when empty, so a single-database project's file stays as it was.
    ...(project.addedDatabases.length > 0 ? { databases: project.addedDatabases } : {}),
    dbSchema: project.dbSchema,
    snippets: project.snippets,
    pages: project.pages.map((page) => ({
      id: page.id,
      name: page.name,
      nodes: serializeNodes(page.nodes),
      edges: serializeEdges(page.edges),
    })),
  };
}

function defaultSizeFor(kind: AnyNode["type"]): { width: number; height: number } {
  if (kind === "group") return GROUP_SIZE;
  if (kind === "note") return NOTE_SIZE;
  if (kind === "table") return { width: TABLE_NODE_WIDTH, height: 0 };
  if (kind === "resultBlock") return RESULT_BLOCK_SIZE;
  return BLOCK_SIZE;
}

export function deserializeNodes(rawNodes: NotebookNode[] | undefined): AnyNode[] {
  return sortGroupsFirst(
    (rawNodes ?? []).map((raw) => {
      const kind = raw.type ?? "sqlBlock";
      const data = raw.data as SqlBlockData & ResultBlockData & GroupBlockData & NoteBlockData;
      const fallback = defaultSizeFor(kind);
      // A collapsed block stays header-sized and a table fits its columns: never force their height.
      const hasNaturalHeight = data.collapsed === true || kind === "table";
      return {
        id: raw.id,
        type: kind,
        position: raw.position,
        ...(raw.parentId ? { parentId: raw.parentId } : {}),
        data: raw.data,
        width: data.width ?? fallback.width,
        ...(hasNaturalHeight ? {} : { height: data.height ?? fallback.height }),
      } as AnyNode;
    }),
  );
}

/** Older files stored untyped edges: an edge into a result block was the
 *  result link, anything else a user-drawn link, which now means "run after". */
function deserializeEdges(rawEdges: NotebookEdge[] | undefined, nodes: AnyNode[]): LinkEdge[] {
  const resultBlockIds = new Set(
    nodes.filter((node) => node.type === "resultBlock").map((node) => node.id),
  );
  const existingIds = new Set(nodes.map((node) => node.id));
  return (rawEdges ?? [])
    .filter((raw) => existingIds.has(raw.source) && existingIds.has(raw.target))
    .map((raw) => {
      const kind = raw.kind ?? (resultBlockIds.has(raw.target) ? "result" : "flow");
      return createLink(kind, raw.source, raw.target, raw.label, kind === "flow" ? raw.condition : undefined);
    });
}

function deserializePage(id: string, name: string, rawNodes?: NotebookNode[], rawEdges?: NotebookEdge[]): Page {
  const nodes = deserializeNodes(rawNodes);
  return { id, name, nodes, edges: deserializeEdges(rawEdges, nodes) };
}

/** Read a project file of any version. Pre-v4 flat files become one page. */
export function deserializeProject(file: NotebookFile): ProjectSnapshot {
  const pages =
    file.pages && file.pages.length > 0
      ? file.pages.map((page) => deserializePage(page.id, page.name, page.nodes, page.edges))
      : [deserializePage(createId("page"), "Page 1", file.nodes, file.edges)];
  return {
    name: file.name ?? "untitled",
    connection: file.connection !== undefined ? file.connection : connectionFromLegacyFields(file.dbPath),
    addedDatabases: file.databases ?? [],
    dbSchema: file.dbSchema ?? [],
    snippets: file.snippets ?? [],
    pages,
  };
}
