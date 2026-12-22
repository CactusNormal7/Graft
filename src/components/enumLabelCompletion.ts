import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { Facet } from "@codemirror/state";
import { enumLabelCompletion } from "../domain/enumCompletion";
import type { EnumInfo } from "../types";
import { schemaTablesFacet } from "./tableHoverTooltip";

/** The database's enum types (PostgreSQL), for label completion. */
export const enumTypesFacet = Facet.define<EnumInfo[], EnumInfo[]>({
  combine: (values) => values[0] ?? [],
});

/** Label without a closing quote: the completion stays open while typing it. */
const TYPED_LABEL = /^(?:[^']|'')*$/;

/** Inside `status = '…`, the labels of the column's enum type. */
export function enumLabelCompletionSource(context: CompletionContext): CompletionResult | null {
  const line = context.state.doc.lineAt(context.pos);
  const textBeforeCaret = line.text.slice(0, context.pos - line.from);
  const found = enumLabelCompletion(
    textBeforeCaret,
    context.state.facet(schemaTablesFacet),
    context.state.facet(enumTypesFacet),
  );
  if (!found) return null;
  return {
    from: line.from + found.from,
    options: found.labels.map((label) => ({ label, type: "enum", detail: "enum label" })),
    validFor: TYPED_LABEL,
  };
}
