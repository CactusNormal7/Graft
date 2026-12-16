/**
 * Moving data in and out of SQL: INSERT scripts generated from a result, and
 * `.json` / `.sql` files imported as reviewable script blocks. Nothing here
 * executes SQL: generated scripts always land in a block for review first.
 */
import { invoke } from "@tauri-apps/api/core";
import { generateInserts, jsonToInserts, warningsHeader } from "../../domain/orm";
import { basename } from "../../domain/paths";
import { pickExportFile, pickImportFile } from "../../native";
import type { QueryResult } from "../../types";
import type { GraftState, SliceCreator } from "../graftState";
import { isResultNode, isSqlNode } from "../canvasModel";
import { sqlDialectOf } from "../projectSnapshot";

export interface DataTransferSlice {
  /** INSERTs rebuilding a block's result, opened in a new script block. */
  generateInserts: (blockId: string) => void;
  copyInserts: (blockId: string) => Promise<void>;
  exportInserts: (blockId: string) => Promise<void>;
  /** Import a nested `.json` (→ multi-table INSERTs) or a `.sql` file. */
  importDataFile: () => Promise<void>;
}

/** The result displayed for a block: its own, or its result block's. */
function displayedResult(state: GraftState, blockId: string): { title: string; result: QueryResult | null } | null {
  const node = state.nodes.find((candidate) => candidate.id === blockId);
  if (!node) return null;
  if (isResultNode(node)) return { title: node.data.sourceTitle, result: node.data.result };
  if (!isSqlNode(node)) return null;
  const resultBlock = node.data.linkedResultId
    ? state.nodes.find((candidate) => candidate.id === node.data.linkedResultId)
    : undefined;
  const result = resultBlock && isResultNode(resultBlock) ? resultBlock.data.result : node.data.result;
  return { title: node.data.title, result };
}

export const createDataTransferSlice: SliceCreator<DataTransferSlice> = (_set, get) => {
  /** The INSERT script for a block's result, or null (after telling the user why). */
  const buildInsertScript = (blockId: string): { title: string; sql: string } | null => {
    const displayed = displayedResult(get(), blockId);
    if (!displayed?.result || displayed.result.rows.length === 0) {
      get().notify("info", "Run a query that returns rows first.");
      return null;
    }
    const { sql, warnings } = generateInserts(displayed.result, get().dbSchema, sqlDialectOf(get()));
    if (!sql.trim()) {
      get().notify("info", "Nothing to generate.", warnings.join("\n"));
      return null;
    }
    return { title: `INSERTs — ${displayed.title}`, sql: warningsHeader(warnings) + sql };
  };

  const openScript = (title: string, sql: string) =>
    get().openSqlBlock({ title, blockType: "script", sql });

  return {
    generateInserts: (blockId) => {
      const script = buildInsertScript(blockId);
      if (script) openScript(script.title, script.sql);
    },

    copyInserts: async (blockId) => {
      const script = buildInsertScript(blockId);
      if (!script) return;
      await navigator.clipboard.writeText(script.sql);
      get().notify("success", "INSERT statements copied.");
    },

    exportInserts: async (blockId) => {
      const script = buildInsertScript(blockId);
      if (!script) return;
      const path = await pickExportFile(`${script.title}.sql`);
      if (!path) return;
      try {
        await invoke("write_text_file", { path, contents: script.sql });
        get().notify("success", `Exported to ${basename(path)}.`);
      } catch (error) {
        get().notify("error", "Could not write the file.", String(error));
      }
    },

    importDataFile: async () => {
      const path = await pickImportFile();
      if (!path) return;
      let contents: string;
      try {
        contents = await invoke<string>("read_text_file", { path });
      } catch (error) {
        get().notify("error", "Could not read the file.", String(error));
        return;
      }

      const fileName = basename(path);
      if (!path.toLowerCase().endsWith(".json")) {
        openScript(fileName, contents);
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(contents);
      } catch (error) {
        get().notify("error", "This file is not valid JSON.", String(error));
        return;
      }
      const { sql, warnings } = jsonToInserts(parsed, get().dbSchema, sqlDialectOf(get()));
      if (!sql.trim()) {
        get().notify("info", "Nothing to import.", warnings.join("\n"));
        return;
      }
      openScript(fileName, warningsHeader(warnings) + sql);
    },
  };
};
