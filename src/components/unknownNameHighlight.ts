/**
 * CodeMirror extension underlining, as the user types, tables that neither
 * the database nor the page knows (`domain/unknownTables.ts`) and qualified
 * columns their table lacks (`domain/unknownColumns.ts`). Hovering the mark
 * says why; nothing stops the block from running.
 */
import { Facet, RangeSetBuilder } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { findUnknownTables } from "../domain/unknownTables";
import { findUnknownColumns } from "../domain/unknownColumns";
import { schemaTablesFacet } from "./tableHoverTooltip";

/** The table names the page knows; an empty set turns the check off. */
export const knownTablesFacet = Facet.define<ReadonlySet<string>, ReadonlySet<string>>({
  combine: (values) => values[0] ?? new Set(),
});

interface UnknownName {
  from: number;
  to: number;
  explanation: string;
}

function unknownNames(sql: string, view: EditorView): UnknownName[] {
  const knownTables = view.state.facet(knownTablesFacet);
  if (knownTables.size === 0) return [];
  const tables = findUnknownTables(sql, knownTables).map(({ from, to, name }) => ({
    from,
    to,
    explanation: `Unknown table "${name}": not in the database, not created on this page`,
  }));
  const columns = findUnknownColumns(sql, view.state.facet(schemaTablesFacet)).map(({ from, to, column, table }) => ({
    from,
    to,
    explanation: `"${table}" has no column "${column}"`,
  }));
  return [...tables, ...columns].sort((first, second) => first.from - second.from);
}

function decorationsFor(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const name of unknownNames(view.state.doc.toString(), view)) {
    const mark = Decoration.mark({ class: "cm-sql-unknown-name", attributes: { title: name.explanation } });
    builder.add(name.from, name.to, mark);
  }
  return builder.finish();
}

export const unknownNameHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorationsFor(view);
    }
    update(update: ViewUpdate) {
      const hasNewNames =
        update.startState.facet(knownTablesFacet) !== update.state.facet(knownTablesFacet) ||
        update.startState.facet(schemaTablesFacet) !== update.state.facet(schemaTablesFacet);
      if (update.docChanged || hasNewNames) this.decorations = decorationsFor(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
