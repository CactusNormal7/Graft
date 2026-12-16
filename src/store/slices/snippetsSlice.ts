/** Favorites: saved SQL reusable in any block as a `{{name}}` subquery. */
import { insertIntoEditor } from "../../components/editorRegistry";
import type { Snippet } from "../../types";
import type { SliceCreator } from "../graftState";
import { createId, isSqlNode } from "../canvasModel";
import { toSnippetName } from "../../domain/snippets";

export interface SnippetsSlice {
  snippets: Snippet[];
  /** Save a block's SQL under `name` (normalized to the `{{name}}` charset). */
  saveBlockAsSnippet: (blockId: string, name: string) => void;
  deleteSnippet: (id: string) => void;
  /** Insert `{{name}}` at the caret of the focused block. */
  insertSnippetReference: (id: string) => void;
  /** New block seeded with the snippet's SQL. */
  addBlockFromSnippet: (id: string) => void;
}

export const createSnippetsSlice: SliceCreator<SnippetsSlice> = (set, get) => ({
  snippets: [],

  saveBlockAsSnippet: (blockId, name) => {
    const snippetName = toSnippetName(name);
    const block = get().nodes.find((node) => node.id === blockId);
    if (!snippetName || !block || !isSqlNode(block)) return;
    const snippet: Snippet = {
      id: createId("snippet"),
      name: snippetName,
      sql: block.data.sql,
      blockType: block.data.blockType,
    };
    // Favorites are keyed by their reference name: saving again overwrites.
    set({ snippets: [...get().snippets.filter((existing) => existing.name !== snippetName), snippet] });
    get().notify("success", `Saved as {{${snippetName}}}.`);
  },

  deleteSnippet: (id) => set({ snippets: get().snippets.filter((snippet) => snippet.id !== id) }),

  insertSnippetReference: (id) => {
    const snippet = get().snippets.find((candidate) => candidate.id === id);
    const focusedBlockId = get().focusedBlockId;
    if (snippet && focusedBlockId) insertIntoEditor(focusedBlockId, `{{${snippet.name}}}`);
  },

  addBlockFromSnippet: (id) => {
    const snippet = get().snippets.find((candidate) => candidate.id === id);
    if (!snippet) return;
    get().openSqlBlock({ title: snippet.name, blockType: snippet.blockType, sql: snippet.sql });
  },
});
