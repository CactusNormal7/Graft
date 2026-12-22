/**
 * Export of one canvas page as a text file: a SQL script to run or commit as a
 * migration, a Markdown document for a review or a wiki, or a standalone HTML
 * report to open in any browser, print or send. Markdown and HTML also show
 * each block's last result as a table, so an audit page reads as a report.
 *
 * Blocks come in execution order (the caller orders them: links first, then
 * top to bottom); notes lead, since they give the context.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { BlockType, QueryResult } from "../types";
import { tagsSearchText } from "./blockTags";
import { formatResult } from "./resultExport";

export type PageExportFormat = "sql" | "markdown" | "html";

export interface ExportedBlock {
  title: string;
  blockType: BlockType;
  /** Ready to run: favorite references already expanded. */
  sql: string;
  tags?: string[];
  /** The result shown for the block, if it ran; Markdown and HTML only. */
  result?: QueryResult | null;
}

export interface ExportedPage {
  projectName: string;
  pageName: string;
  blocks: ExportedBlock[];
  notes: string[];
}

export const PAGE_EXPORT_EXTENSION: Record<PageExportFormat, string> = { sql: "sql", markdown: "md", html: "html" };

const SQL_RULE = `-- ${"-".repeat(70)}`;
/** Rows of a result written into a Markdown or HTML report; past this, a line says how many were left out. */
export const MAX_EXPORTED_RESULT_ROWS = 50;

export function exportPage(page: ExportedPage, format: PageExportFormat): string {
  if (format === "sql") return pageAsSqlScript(page);
  if (format === "markdown") return pageAsMarkdown(page);
  return pageAsHtml(page);
}

function pageAsSqlScript({ projectName, pageName, blocks, notes }: ExportedPage): string {
  const header = [`-- ${projectName} · ${pageName}`, "-- Exported from Graft. Blocks in execution order."];
  // Line comments rather than /* */: a note may itself contain "*/".
  const noteComments = notes.map((note) => asLineComments(note));
  const blockSections = blocks.map((block) =>
    [SQL_RULE, `-- ${blockHeading(block)}`, SQL_RULE, block.sql.trim()].join("\n"),
  );
  return [header.join("\n"), ...noteComments, ...blockSections].join("\n\n") + "\n";
}

function pageAsMarkdown({ projectName, pageName, blocks, notes }: ExportedPage): string {
  const header = `# ${pageName}\n\n_${projectName} · exported from Graft, blocks in execution order._`;
  const blockSections = blocks.map((block) => {
    const tags = tagsSearchText(block.tags);
    const subtitle = `\`${block.blockType}\`${tags ? ` · ${tags}` : ""}`;
    const sections = [`## ${block.title}`, subtitle, sqlFence(block.sql.trim()), resultAsMarkdown(block.result)];
    return sections.filter(Boolean).join("\n\n");
  });
  return [header, ...notes.map((note) => note.trim()), ...blockSections].join("\n\n") + "\n";
}

/** The block's result as a Markdown table (or its affected rows), "" when it never ran. */
function resultAsMarkdown(result: QueryResult | null | undefined): string {
  if (!result) return "";
  if (result.columns.length === 0) return `_${result.rows_affected} row(s) affected._`;
  if (result.rows.length === 0) return "_No rows._";
  const { shownRows, leftOutCount } = rowsToShow(result);
  const table = formatResult({ ...result, rows: shownRows }, "markdown").trimEnd();
  return leftOutCount > 0 ? `${table}\n\n_${leftOutCount} more row(s) not shown._` : table;
}

/** The first rows of a result for a report, and how many it leaves out (counting rows the backend never sent). */
function rowsToShow(result: QueryResult): { shownRows: QueryResult["rows"]; leftOutCount: number } {
  const shownRows = result.rows.slice(0, MAX_EXPORTED_RESULT_ROWS);
  const totalRows = Math.max(result.total_rows ?? result.rows.length, result.rows.length);
  return { shownRows, leftOutCount: totalRows - shownRows.length };
}

/** A self-contained page: inline styles, no script, no external resource, so it opens anywhere and prints cleanly. */
function pageAsHtml({ projectName, pageName, blocks, notes }: ExportedPage): string {
  const noteSections = notes.map((note) => `<aside class="note">${escapeHtml(note.trim())}</aside>`);
  const blockSections = blocks.map(blockAsHtml);
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${escapeHtml(`${pageName} · ${projectName}`)}</title>`,
    `<style>${HTML_REPORT_STYLE}</style>`,
    "</head>",
    "<body>",
    `<h1>${escapeHtml(pageName)}</h1>`,
    `<p class="meta">${escapeHtml(projectName)} · exported from Graft, blocks in execution order.</p>`,
    ...noteSections,
    ...blockSections,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function blockAsHtml(block: ExportedBlock): string {
  const tags = tagsSearchText(block.tags);
  const subtitle = `<span class="type">${escapeHtml(block.blockType)}</span>${tags ? ` ${escapeHtml(tags)}` : ""}`;
  return [
    "<section>",
    `<h2>${escapeHtml(block.title)}</h2>`,
    `<p class="meta">${subtitle}</p>`,
    `<pre><code>${escapeHtml(block.sql.trim())}</code></pre>`,
    resultAsHtml(block.result),
    "</section>",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The block's result as an HTML table (or its affected rows), "" when it never ran. */
function resultAsHtml(result: QueryResult | null | undefined): string {
  if (!result) return "";
  if (result.columns.length === 0) return `<p class="meta">${result.rows_affected} row(s) affected.</p>`;
  if (result.rows.length === 0) return '<p class="meta">No rows.</p>';
  const { shownRows, leftOutCount } = rowsToShow(result);
  const header = `<tr>${result.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join("")}</tr>`;
  const body = shownRows.map((row) => `<tr>${row.map(cellAsHtml).join("")}</tr>`);
  const table = ["<table>", `<thead>${header}</thead>`, "<tbody>", ...body, "</tbody>", "</table>"].join("\n");
  return leftOutCount > 0 ? `${table}\n<p class="meta">${leftOutCount} more row(s) not shown.</p>` : table;
}

/** NULL is shown apart from the text 'NULL'. */
function cellAsHtml(value: string | number | boolean | null): string {
  if (value === null) return '<td class="null">NULL</td>';
  return `<td>${escapeHtml(String(value))}</td>`;
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Every text from the page (titles, SQL, cell values) goes through here, so none can inject markup. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

/** Graft's light, rounded look, kept small enough to read in the file. */
const HTML_REPORT_STYLE = [
  "body{font:14px/1.5 ui-sans-serif,system-ui,sans-serif;color:#1f2328;max-width:960px;margin:40px auto;padding:0 24px}",
  "h1{margin:0 0 4px}h2{margin:0 0 2px;font-size:17px}",
  ".meta{color:#6b7280;margin:0 0 12px}",
  ".type{background:#eef2ff;color:#4338ca;border-radius:999px;padding:1px 8px;font-size:12px}",
  "section{border:1px solid #e5e7eb;border-radius:14px;padding:16px 18px;margin:16px 0}",
  ".note{background:#fffbeb;border-radius:14px;padding:12px 16px;margin:16px 0;white-space:pre-wrap}",
  "pre{background:#f6f8fa;border-radius:10px;padding:12px;overflow:auto;margin:0 0 12px}",
  "code,td{font:12.5px/1.45 ui-monospace,'JetBrains Mono',monospace}",
  "table{border-collapse:collapse;width:100%;font-size:12.5px}",
  "th,td{border-bottom:1px solid #eef0f2;padding:4px 8px;text-align:left;vertical-align:top;white-space:pre-wrap}",
  "th{background:#f9fafb;font-weight:600}",
  "pre,tr{break-inside:avoid}thead{display:table-header-group}",
  ".null{color:#9ca3af;font-style:italic}",
].join("\n");

function blockHeading(block: ExportedBlock): string {
  const tags = tagsSearchText(block.tags);
  return `${block.title}  [${block.blockType}]${tags ? `  ${tags}` : ""}`;
}

function asLineComments(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => (line.trim() === "" ? "--" : `-- ${line}`))
    .join("\n");
}

/** A fence longer than any backtick run in the SQL, so the block never closes early. */
function sqlFence(sql: string): string {
  const longestRun = Math.max(2, ...(sql.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}sql\n${sql}\n${fence}`;
}
