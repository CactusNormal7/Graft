import { isSqlNode } from "./canvasModel";
import type { GraftState } from "./graftState";

/** The tag the page's blocks are filtered by, or null. A filter on a tag this
 *  page does not use (left from another page or project) filters nothing. */
export function activeBlockTag(state: GraftState): string | null {
  const tag = state.blockTagFilter;
  if (tag === null) return null;
  const isUsedOnPage = state.nodes.some((node) => isSqlNode(node) && node.data.tags?.includes(tag));
  return isUsedOnPage ? tag : null;
}
