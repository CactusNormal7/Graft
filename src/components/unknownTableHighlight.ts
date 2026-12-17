/**
 * CodeMirror extension underlining tables that neither the database nor the
 * page knows (see `domain/unknownTables.ts`), as the user types. Hovering the
 * mark says why; nothing stops the block from running.
 */
import { Facet, RangeSetBuilder } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { findUnknownTables } from "../domain/unknownTables";

/** The table names the page knows; an empty set turns the check off. */
export const knownTablesFacet = Facet.define<ReadonlySet<string>, ReadonlySet<string>>({
  combine: (values) => values[0] ?? new Set(),
});

function decorationsFor(view: EditorView): DecorationSet {
  const knownTables = view.state.facet(knownTablesFacet);
  if (knownTables.size === 0) return Decoration.none;
  const builder = new RangeSetBuilder<Decoration>();
  for (const table of findUnknownTables(view.state.doc.toString(), knownTables)) {
    const mark = Decoration.mark({
      class: "cm-sql-unknown-table",
      attributes: { title: `Unknown table "${table.name}": not in the database, not created on this page` },
    });
    builder.add(table.from, table.to, mark);
  }
  return builder.finish();
}

export const unknownTableHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorationsFor(view);
    }
    update(update: ViewUpdate) {
      const hasNewNames = update.startState.facet(knownTablesFacet) !== update.state.facet(knownTablesFacet);
      if (update.docChanged || hasNewNames) this.decorations = decorationsFor(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
