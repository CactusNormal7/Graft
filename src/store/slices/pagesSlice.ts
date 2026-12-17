/**
 * Pages: independent canvases inside one project, shown as tabs. The active
 * page is edited through the top-level `nodes` / `edges` working copy and
 * written back into `pages` when switching or saving.
 */
import { makeLinkId } from "../../domain/links";
import { TABLE_NODE_WIDTH, layoutSchemaDiagram } from "../../domain/schemaDiagram";
import type { SliceCreator } from "../graftState";
import { createId, isResultNode, isSqlNode, type AnyNode, type Page, type TableNode } from "../canvasModel";
import { pagesWithActiveCommitted } from "../projectSnapshot";
import { countMatches, replaceMatches, type TextQuery } from "../../domain/textReplace";

export interface PagesSlice {
  pages: Page[];
  activePageId: string;
  addPage: () => void;
  renamePage: (id: string, name: string) => void;
  duplicatePage: (id: string) => void;
  deletePage: (id: string) => void;
  switchPage: (id: string) => void;
  /** A new page drawing every table of the database, joined by its foreign keys. */
  openSchemaDiagram: () => void;
  /** Replace `query` in the SQL of every block of every page. */
  replaceInAllBlocks: (query: TextQuery, replacement: string) => BlockMatchCount;
}

export interface BlockMatchCount {
  matchCount: number;
  blockCount: number;
}

/** How often `query` occurs in the SQL of the project's blocks, all pages included. */
export function countMatchesInBlocks(pages: Page[], query: TextQuery): BlockMatchCount {
  const counts = pages.flatMap((page) =>
    page.nodes.filter(isSqlNode).map((block) => countMatches(block.data.sql, query)),
  );
  return {
    matchCount: counts.reduce((total, count) => total + count, 0),
    blockCount: counts.filter((count) => count > 0).length,
  };
}

const SCHEMA_DIAGRAM_PAGE_NAME = "Schema diagram";

const INITIAL_PAGE: Page = { id: "page-initial", name: "Page 1", nodes: [], edges: [] };

/** Copy a page with fresh ids, rewriting parent and link references. */
function clonePage(page: Page, name: string): Page {
  const newIds = new Map(page.nodes.map((node) => [node.id, createId("block")]));
  const renamed = (id: string) => newIds.get(id) ?? id;
  return {
    id: createId("page"),
    name,
    nodes: page.nodes.map((node) => {
      const copy = {
        ...node,
        id: renamed(node.id),
        selected: false,
        ...(node.parentId ? { parentId: renamed(node.parentId) } : {}),
      } as AnyNode;
      if (isSqlNode(copy) && copy.data.linkedResultId) {
        copy.data = { ...copy.data, linkedResultId: renamed(copy.data.linkedResultId) };
      }
      if (isResultNode(copy)) copy.data = { ...copy.data, sourceId: renamed(copy.data.sourceId) };
      return copy;
    }),
    edges: page.edges.map((edge) => {
      const source = renamed(edge.source);
      const target = renamed(edge.target);
      return { ...edge, id: makeLinkId(edge.data?.kind ?? "flow", source, target), source, target, selected: false };
    }),
  };
}

export const createPagesSlice: SliceCreator<PagesSlice> = (set, get) => {
  const openPage = (pages: Page[], page: Page) =>
    set({ pages, activePageId: page.id, nodes: page.nodes, edges: page.edges, focusedBlockId: null });

  return {
    pages: [INITIAL_PAGE],
    activePageId: INITIAL_PAGE.id,

    openSchemaDiagram: () => {
      const tables = get().dbSchema;
      if (tables.length === 0) {
        get().notify("info", "No tables to draw.", "Connect a database that has tables, or refresh the schema.");
        return;
      }
      const positions = layoutSchemaDiagram(tables);
      const nodes: TableNode[] = tables.map((table) => ({
        id: createId("table"),
        type: "table",
        position: positions.get(table.name)!,
        width: TABLE_NODE_WIDTH,
        data: { table: table.name, width: TABLE_NODE_WIDTH },
      }));
      const pages = pagesWithActiveCommitted(get());
      const page: Page = { id: createId("page"), name: SCHEMA_DIAGRAM_PAGE_NAME, nodes, edges: [] };
      openPage([...pages, page], page);
    },

    addPage: () => {
      const pages = pagesWithActiveCommitted(get());
      const page: Page = { id: createId("page"), name: `Page ${pages.length + 1}`, nodes: [], edges: [] };
      openPage([...pages, page], page);
    },

    renamePage: (id, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      set({ pages: get().pages.map((page) => (page.id === id ? { ...page, name: trimmed } : page)) });
    },

    duplicatePage: (id) => {
      const pages = pagesWithActiveCommitted(get());
      const source = pages.find((page) => page.id === id);
      if (!source) return;
      const copy = clonePage(source, `${source.name} (copy)`);
      const insertAt = pages.indexOf(source) + 1;
      openPage([...pages.slice(0, insertAt), copy, ...pages.slice(insertAt)], copy);
    },

    deletePage: (id) => {
      const state = get();
      if (state.pages.length <= 1) return;
      const pages = pagesWithActiveCommitted(state).filter((page) => page.id !== id);
      if (state.activePageId === id) openPage(pages, pages[0]);
      else set({ pages });
    },

    switchPage: (id) => {
      const state = get();
      if (id === state.activePageId) return;
      const pages = pagesWithActiveCommitted(state);
      const target = pages.find((page) => page.id === id);
      if (target) openPage(pages, target);
    },

    replaceInAllBlocks: (query, replacement) => {
      const state = get();
      const pages = pagesWithActiveCommitted(state);
      const counted = countMatchesInBlocks(pages, query);
      if (counted.matchCount === 0) return counted;

      const replacePage = (page: Page): Page => ({
        ...page,
        nodes: page.nodes.map((node) =>
          isSqlNode(node) && countMatches(node.data.sql, query) > 0
            ? { ...node, data: { ...node.data, sql: replaceMatches(node.data.sql, query, replacement) } }
            : node,
        ),
      });
      const replacedPages = pages.map(replacePage);
      const activePage = replacedPages.find((page) => page.id === state.activePageId);
      set({ pages: replacedPages, ...(activePage ? { nodes: activePage.nodes } : {}) });
      return counted;
    },
  };
};
