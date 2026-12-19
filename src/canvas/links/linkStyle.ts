/** Visual vocabulary of links, shared by the edge, its arrowheads and the legend. */
import type { LinkKind } from "../../domain/links";

export const LINK_KIND_LABEL: Record<LinkKind, string> = {
  flow: "Runs after",
  result: "Result",
  dependency: "Uses",
  reference: "Foreign key",
};

export const LINK_KIND_DESCRIPTION: Record<LinkKind, string> = {
  flow: "Execution link: the target runs after the source (Run chain).",
  result: "The source block's result, shown in its own block.",
  dependency: "Detected from the SQL: the target uses an object the source creates.",
  reference: "Foreign key: the source table references the target table.",
};

export function arrowMarkerId(kind: LinkKind, isHighlighted: boolean): string {
  return `graft-arrow-${kind}${isHighlighted ? "-highlighted" : ""}`;
}
