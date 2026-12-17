/**
 * CodeMirror extension underlining where the last run failed (wavy mark on
 * the token, tinted line). The highlight goes away at the first edit: the
 * error then describes text that no longer exists.
 */
import { StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import type { SqlErrorRange } from "../domain/sqlErrorLocation";

const setErrorRange = StateEffect.define<SqlErrorRange | null>();
const errorMark = Decoration.mark({ class: "cm-sql-error" });
const errorLine = Decoration.line({ class: "cm-sql-error-line" });

function decorationsFor(range: SqlErrorRange | null, doc: Text): DecorationSet {
  if (!range) return Decoration.none;
  const from = Math.min(range.from, doc.length);
  const to = Math.min(range.to, doc.length);
  if (from >= to) return Decoration.none;
  return Decoration.set([errorLine.range(doc.lineAt(from).from), errorMark.range(from, to)], true);
}

export const sqlErrorHighlight = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setErrorRange)) return decorationsFor(effect.value, transaction.state.doc);
    }
    return transaction.docChanged ? Decoration.none : decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function showSqlError(view: EditorView, range: SqlErrorRange | null) {
  view.dispatch({ effects: setErrorRange.of(range) });
}
