/**
 * Export of one canvas page as a text file: a SQL script to run or commit as a
 * migration, or a Markdown document for a review or a wiki.
 *
 * Blocks come in execution order (the caller orders them: links first, then
 * top to bottom); notes lead, since they give the context.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { BlockType } from "../types";
import { tagsSearchText } from "./blockTags";

export type PageExportFormat = "sql" | "markdown";

export interface ExportedBlock {
  title: string;
  blockType: BlockType;
  /** Ready to run: favorite references already expanded. */
  sql: string;
  tags?: string[];
}

export interface ExportedPage {
  projectName: string;
  pageName: string;
  blocks: ExportedBlock[];
  notes: string[];
}

export const PAGE_EXPORT_EXTENSION: Record<PageExportFormat, string> = { sql: "sql", markdown: "md" };

const SQL_RULE = `-- ${"-".repeat(70)}`;

export function exportPage(page: ExportedPage, format: PageExportFormat): string {
  return format === "sql" ? pageAsSqlScript(page) : pageAsMarkdown(page);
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
    return `## ${block.title}\n\n${subtitle}\n\n${sqlFence(block.sql.trim())}`;
  });
  return [header, ...notes.map((note) => note.trim()), ...blockSections].join("\n\n") + "\n";
}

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
