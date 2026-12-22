/**
 * Stored links of the active page: user-drawn `flow` links and the `result`
 * links Graft maintains. Derived `dependency` links are not stored here; the
 * canvas computes them from the SQL (see `useCanvasLinks`).
 */
import { applyEdgeChanges, type Connection, type EdgeChange } from "@xyflow/react";
import { checkFlowLink, type LinkCheck } from "../../domain/links";
import type { RunCondition } from "../../domain/runConditions";
import type { SliceCreator } from "../graftState";
import { createLink, isSqlNode, type LinkEdge } from "../canvasModel";

export interface LinksSlice {
  /** Stored links of the active page (see `pagesSlice`). */
  edges: LinkEdge[];
  onEdgesChange: (changes: EdgeChange<LinkEdge>[]) => void;
  /** Whether `source → target` may become a flow link, with the reason if not. */
  checkConnection: (source: string, target: string) => LinkCheck;
  /** Draw a flow link (React Flow `onConnect`); refused connections are reported. */
  connectBlocks: (connection: Connection) => void;
  setLinkLabel: (id: string, label: string) => void;
  /** Make a flow link conditional ("ifRows" / "ifNoRows"), or unconditional. */
  setLinkCondition: (id: string, condition: RunCondition | undefined) => void;
  deleteLink: (id: string) => void;
  /** Reverse a flow link: the target now runs first. Its condition, which
   *  was about the old source's rows, is dropped. */
  reverseLink: (id: string) => void;
}

export const createLinksSlice: SliceCreator<LinksSlice> = (set, get) => ({
  edges: [],

  onEdgesChange: (changes) => set({ edges: applyEdgeChanges(changes, get().edges) }),

  checkConnection: (source, target) => {
    const sqlBlockIds = new Set(get().nodes.filter(isSqlNode).map((node) => node.id));
    const links = get().edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      kind: edge.data?.kind ?? "flow",
    }));
    return checkFlowLink(source, target, links, sqlBlockIds);
  },

  connectBlocks: ({ source, target }) => {
    if (!source || !target) return;
    const check = get().checkConnection(source, target);
    if (!check.isAllowed) {
      get().notify("info", check.reason);
      return;
    }
    set({ edges: [...get().edges, createLink("flow", source, target)] });
  },

  setLinkLabel: (id, label) =>
    set({
      edges: get().edges.map((edge) =>
        edge.id === id && edge.data
          ? { ...edge, data: { ...edge.data, label: label.trim() || undefined } }
          : edge,
      ),
    }),

  setLinkCondition: (id, condition) =>
    set({
      edges: get().edges.map((edge) =>
        edge.id === id && edge.data?.kind === "flow" ? { ...edge, data: { ...edge.data, condition } } : edge,
      ),
    }),

  deleteLink: (id) => set({ edges: get().edges.filter((edge) => edge.id !== id || edge.deletable === false) }),

  reverseLink: (id) => {
    const link = get().edges.find((edge) => edge.id === id);
    if (!link || link.data?.kind !== "flow") return;
    const others = get().edges.filter((edge) => edge.id !== id);
    set({ edges: others });
    const check = get().checkConnection(link.target, link.source);
    if (!check.isAllowed) {
      set({ edges: [...others, link] });
      get().notify("info", check.reason);
      return;
    }
    set({ edges: [...others, createLink("flow", link.target, link.source, link.data.label)] });
  },
});
