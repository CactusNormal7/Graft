/**
 * Enum labels to offer while typing a string compared with an enum column:
 * `status = '`, `status <> 'pa`, `status IN ('open', '`. The column is found
 * by name among the schema's tables; when several tables share the name with
 * different enum types, every label of those types is offered.
 *
 * Pure module: no React, no store, no CodeMirror.
 */
import type { EnumInfo, TableInfo } from "../types";

export interface EnumLabelCompletion {
  /** Where the typed part of the label starts, in the text given. */
  from: number;
  labels: string[];
}

/** `column = '`, `column != '`, `column IN ('a', '`, then the label typed so far. */
const COMPARED_STRING_PATTERN =
  /([A-Za-z_][\w$]*)"?\s*(?:=|<>|!=|\bIN\s*\(\s*(?:'(?:[^']|'')*'\s*,\s*)*)\s*'((?:[^']|'')*)$/i;

/** `"public"."status"` or `status[]` → `status`, to match an enum's name. */
function bareTypeName(dataType: string): string {
  return dataType.replace(/\[\]$/, "").replace(/"/g, "").split(".").pop()!.toLowerCase();
}

export function enumLabelCompletion(
  textBeforeCaret: string,
  tables: TableInfo[],
  enums: EnumInfo[],
): EnumLabelCompletion | null {
  if (enums.length === 0) return null;
  const match = COMPARED_STRING_PATTERN.exec(textBeforeCaret);
  if (!match) return null;
  const [, columnName, typedLabel] = match;

  const columnTypes = new Set(
    tables.flatMap((table) =>
      table.columns
        .filter((column) => column.name.toLowerCase() === columnName.toLowerCase())
        .map((column) => bareTypeName(column.data_type)),
    ),
  );
  const labels = enums
    .filter((enumType) => columnTypes.has(bareTypeName(enumType.name)))
    .flatMap((enumType) => enumType.values);
  if (labels.length === 0) return null;
  return { from: textBeforeCaret.length - typedLabel.length, labels: [...new Set(labels)] };
}
