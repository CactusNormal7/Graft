/**
 * CodeMirror extension: hovering a table name shows its columns, types and
 * keys (see `domain/tableHover.ts`), without leaving the block.
 */
import { Facet } from "@codemirror/state";
import { hoverTooltip, type EditorView } from "@codemirror/view";
import { findHoveredTable, summarizeTable, wordAt, type TableSummary } from "../domain/tableHover";
import type { TableInfo } from "../types";

/** The database's tables, as introspected. */
export const schemaTablesFacet = Facet.define<TableInfo[], TableInfo[]>({
  combine: (values) => values[0] ?? [],
});

function element(tag: string, className: string, text = ""): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function renderSummary(summary: TableSummary): HTMLElement {
  const container = element("div", "table-hover");
  container.append(element("div", "table-hover__title", summary.title));
  for (const column of summary.columns) {
    const line = element("div", "table-hover__column");
    line.append(element("span", "table-hover__key", column.isPrimaryKey ? "PK" : column.references ? "FK" : ""));
    line.append(element("span", "table-hover__name", column.name));
    line.append(element("span", "table-hover__type", column.type));
    if (column.references) line.append(element("span", "table-hover__reference", `→ ${column.references}`));
    container.append(line);
  }
  if (summary.hiddenColumnCount > 0) {
    container.append(element("div", "table-hover__more", `and ${summary.hiddenColumnCount} more`));
  }
  return container;
}

export const tableHoverTooltip = hoverTooltip((view: EditorView, position: number) => {
  const line = view.state.doc.lineAt(position);
  const word = wordAt(line.text, position - line.from);
  if (!word) return null;
  const table = findHoveredTable(word.text, view.state.facet(schemaTablesFacet));
  if (!table) return null;
  return {
    pos: line.from + word.from,
    end: line.from + word.to,
    above: true,
    create: () => ({ dom: renderSummary(summarizeTable(table)) }),
  };
});
