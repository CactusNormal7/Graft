/**
 * Moving data in and out of SQL: INSERT scripts generated from a result,
 * `.json` / `.sql` files imported as reviewable script blocks, and a page
 * exported as a SQL script or a Markdown document. Nothing here executes SQL:
 * generated scripts always land in a block for review first.
 */
import { invoke } from "@tauri-apps/api/core";
import { generateInserts, jsonToInserts, warningsHeader, type InsertScript } from "../../domain/orm";
import { csvToInserts } from "../../domain/csvImport";
import { basename } from "../../domain/paths";
import { orderForExecution } from "../../domain/links";
import { expandSnippets } from "../../domain/snippets";
import { PAGE_EXPORT_EXTENSION, exportPage, type PageExportFormat } from "../../domain/pageExport";
import { RESULT_FORMAT_EXTENSION, formatResult, type ResultFormat } from "../../domain/resultExport";
import { pickExportDirectory, pickExportFile, pickImportDirectory, pickImportFile, type ExportFileKind } from "../../native";
import { migrationFiles, migrationsFromFiles, type MigrationFile } from "../../domain/migrationFiles";
import type { QueryResult } from "../../types";
import type { GraftState, SliceCreator } from "../graftState";
import { absolutePosition, displayedResult, isNoteNode, isSqlNode, sqlBlocksInReadingOrder } from "../canvasModel";
import { sqlDialectOf } from "../projectSnapshot";

export interface DataTransferSlice {
  /** INSERTs rebuilding a block's result, opened in a new script block. */
  generateInserts: (blockId: string) => void;
  copyInserts: (blockId: string) => Promise<void>;
  exportInserts: (blockId: string) => Promise<void>;
  /** Import a nested `.json` (→ multi-table INSERTs), a `.csv` (→ INSERTs
   *  into one table) or a `.sql` file. */
  importDataFile: () => Promise<void>;
  /** A block's displayed result (its own, or its result block's) as CSV or JSON. */
  copyResult: (blockId: string, format: ResultFormat) => Promise<void>;
  exportResult: (blockId: string, format: ResultFormat) => Promise<void>;
  /** Write the active page to a file: its notes, then its blocks in execution order. */
  exportActivePage: (format: PageExportFormat) => Promise<void>;
  /** Write the active page's migration blocks, in execution order, as
   *  numbered `.sql` files into a chosen folder. */
  exportMigrationFiles: () => Promise<void>;
  /** A migrations folder's `.sql` files as migration blocks, in a zone named
   *  after the folder, chained in the order a migration tool applies them (not run). */
  importMigrationFolder: () => Promise<void>;
}

const INSERTS_FILE: ExportFileKind = { title: "Export INSERTs", filterName: "SQL", extension: "sql" };
const PAGE_FILE: Record<PageExportFormat, ExportFileKind> = {
  sql: { title: "Export page as SQL", filterName: "SQL", extension: PAGE_EXPORT_EXTENSION.sql },
  markdown: { title: "Export page as Markdown", filterName: "Markdown", extension: PAGE_EXPORT_EXTENSION.markdown },
  html: { title: "Export page as HTML", filterName: "HTML", extension: PAGE_EXPORT_EXTENSION.html },
};
const RESULT_FILE: Record<ResultFormat, ExportFileKind> = {
  csv: { title: "Export result as CSV", filterName: "CSV", extension: RESULT_FORMAT_EXTENSION.csv },
  json: { title: "Export result as JSON", filterName: "JSON", extension: RESULT_FORMAT_EXTENSION.json },
  markdown: { title: "Export result as Markdown", filterName: "Markdown", extension: RESULT_FORMAT_EXTENSION.markdown },
};
const RESULT_FORMAT_LABEL: Record<ResultFormat, string> = { csv: "CSV", json: "JSON", markdown: "a Markdown table" };
const CHARACTERS_NOT_IN_FILE_NAMES = /[\\/:*?"<>|]/g;

/** The SQL blocks of the active page in execution order, favorites expanded,
 *  each with the result it shows. */
function pageBlocksInExecutionOrder(state: GraftState) {
  const blocksById = new Map(state.nodes.filter(isSqlNode).map((block) => [block.id, block]));
  const readingOrder = sqlBlocksInReadingOrder(state.nodes).map((block) => block.id);
  const flowLinks = state.edges.map((edge) => ({
    source: edge.source,
    target: edge.target,
    kind: edge.data?.kind ?? "flow",
  }));
  return orderForExecution(readingOrder, flowLinks).map((id) => {
    const { title, blockType, sql, tags } = blocksById.get(id)!.data;
    const result = displayedResult(state.nodes, id)?.result ?? null;
    return { title, blockType, tags, sql: expandSnippets(sql, state.snippets), result };
  });
}

/** Notes of the page, top to bottom then left to right. */
function notesInReadingOrder(state: GraftState): string[] {
  return state.nodes
    .filter(isNoteNode)
    .filter((note) => note.data.text.trim() !== "")
    .map((note) => ({ text: note.data.text, position: absolutePosition(note, state.nodes) }))
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
    .map((note) => note.text);
}


export const createDataTransferSlice: SliceCreator<DataTransferSlice> = (_set, get) => {
  /** The INSERT script for a block's result, or null (after telling the user why). */
  const buildInsertScript = (blockId: string): { title: string; sql: string } | null => {
    const displayed = displayedResult(get().nodes, blockId);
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

  /** The block's displayed result with columns, or null (after telling the user why). */
  const exportableResult = (blockId: string): { title: string; result: QueryResult } | null => {
    const displayed = displayedResult(get().nodes, blockId);
    if (!displayed?.result || displayed.result.columns.length === 0) {
      get().notify("info", "Run a query that returns rows first.");
      return null;
    }
    if (displayed.result.truncated) {
      get().notify(
        "info",
        `Only the ${displayed.result.rows.length} rows fetched are included.`,
        "Add a WHERE or LIMIT, or export from the database for the full result.",
      );
    }
    return { title: displayed.title, result: displayed.result };
  };

  const csvScript = (contents: string, fileName: string): InsertScript =>
    csvToInserts(contents, fileName, get().dbSchema, sqlDialectOf(get()));

  /** The INSERTs for a nested JSON document, or null (after telling the user why). */
  const jsonScript = (contents: string): InsertScript | null => {
    try {
      return jsonToInserts(JSON.parse(contents), get().dbSchema, sqlDialectOf(get()));
    } catch (error) {
      get().notify("error", "This file is not valid JSON.", String(error));
      return null;
    }
  };

  const openScript = (title: string, sql: string) =>
    get().openSqlBlock({ title, blockType: "script", sql });

  const writeExport = async (defaultName: string, kind: ExportFileKind, contents: string) => {
    const path = await pickExportFile(defaultName.replace(CHARACTERS_NOT_IN_FILE_NAMES, "-"), kind);
    if (!path) return;
    try {
      await invoke("write_text_file", { path, contents });
      get().notify("success", `Exported to ${basename(path)}.`);
    } catch (error) {
      get().notify("error", "Could not write the file.", String(error));
    }
  };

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
      await writeExport(`${script.title}.sql`, INSERTS_FILE, script.sql);
    },

    copyResult: async (blockId, format) => {
      const exportable = exportableResult(blockId);
      if (!exportable) return;
      await navigator.clipboard.writeText(formatResult(exportable.result, format));
      get().notify("success", `Result copied as ${RESULT_FORMAT_LABEL[format]}.`);
    },

    exportResult: async (blockId, format) => {
      const exportable = exportableResult(blockId);
      if (!exportable) return;
      const fileName = `${exportable.title}.${RESULT_FORMAT_EXTENSION[format]}`;
      await writeExport(fileName, RESULT_FILE[format], formatResult(exportable.result, format));
    },

    exportActivePage: async (format) => {
      const state = get();
      const blocks = pageBlocksInExecutionOrder(state);
      const notes = notesInReadingOrder(state);
      if (blocks.length === 0 && notes.length === 0) {
        get().notify("info", "This page has no blocks or notes to export.");
        return;
      }
      const pageName = state.pages.find((page) => page.id === state.activePageId)?.name ?? "Page";
      const projectName = state.projectName ?? "untitled";
      const contents = exportPage({ projectName, pageName, blocks, notes }, format);
      await writeExport(`${projectName} - ${pageName}.${PAGE_EXPORT_EXTENSION[format]}`, PAGE_FILE[format], contents);
    },

    exportMigrationFiles: async () => {
      const migrations = pageBlocksInExecutionOrder(get()).filter((block) => block.blockType === "migration");
      if (migrations.length === 0) {
        get().notify("info", "This page has no migration blocks to export.");
        return;
      }
      const directory = await pickExportDirectory("Export migrations as files");
      if (!directory) return;
      try {
        const written = await invoke<number>("write_sql_files", { directory, files: migrationFiles(migrations) });
        get().notify("success", `Exported ${written} migration file(s) to ${basename(directory)}.`);
      } catch (error) {
        get().notify("error", "Could not write the migration files.", String(error));
      }
    },

    importMigrationFolder: async () => {
      const directory = await pickImportDirectory("Import a migrations folder");
      if (!directory) return;
      let files: MigrationFile[];
      try {
        files = await invoke<MigrationFile[]>("read_sql_files", { directory });
      } catch (error) {
        get().notify("error", "Could not read the migrations folder.", String(error));
        return;
      }
      const migrations = migrationsFromFiles(files);
      if (migrations.length === 0) {
        get().notify("info", `No migration files in ${basename(directory)}.`);
        return;
      }
      get().openMigrationZone(`Migrations · ${basename(directory)}`, migrations);
      get().notify("success", `Imported ${migrations.length} migration(s) from ${basename(directory)}.`);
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
      const extension = fileName.split(".").pop()?.toLowerCase();
      if (extension !== "json" && extension !== "csv") {
        openScript(fileName, contents);
        return;
      }

      const script = extension === "csv" ? csvScript(contents, fileName) : jsonScript(contents);
      if (!script) return;
      const { sql, warnings } = script;
      if (!sql.trim()) {
        get().notify("info", "Nothing to import.", warnings.join("\n"));
        return;
      }
      openScript(fileName, warningsHeader(warnings) + sql);
    },
  };
};
