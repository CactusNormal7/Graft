/**
 * The links drawn on the canvas: the stored ones (flow, result) plus, when
 * enabled, the dependency links derived from the blocks' SQL.
 */
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { deriveDependencyLinks } from "../../domain/dependencies";
import { makeLinkId } from "../../domain/links";
import { isSqlNode, type LinkEdge } from "../../store/canvasModel";
import { useGraftStore } from "../../store/useGraftStore";

/** Separates a block id from its SQL in the memo key (never typed by users). */
const KEY_SEPARATOR = "\u0000";

/** Ids and SQL of the page's blocks, stable across drags and selections. */
function useBlockSqlEntries(): string[] {
  return useGraftStore(
    useShallow((state) =>
      state.nodes.filter(isSqlNode).map((node) => `${node.id}${KEY_SEPARATOR}${node.data.sql}`),
    ),
  );
}

export function useDependencyLinks(storedLinks: LinkEdge[], isEnabled: boolean): LinkEdge[] {
  const blockSqlEntries = useBlockSqlEntries();

  const derived = useMemo(() => {
    if (!isEnabled) return [];
    const blocks = blockSqlEntries.map((entry) => {
      const [id, sql] = entry.split(KEY_SEPARATOR);
      return { id, sql };
    });
    return deriveDependencyLinks(blocks);
  }, [blockSqlEntries, isEnabled]);

  return useMemo(() => {
    // An explicit execution link already says "runs after": no need to draw both.
    const flowPairs = new Set(
      storedLinks.filter((link) => link.data?.kind === "flow").map((link) => `${link.source}->${link.target}`),
    );
    return derived
      .filter((link) => !flowPairs.has(`${link.source}->${link.target}`))
      .map((link) => ({
        id: makeLinkId("dependency", link.source, link.target),
        type: "link" as const,
        source: link.source,
        target: link.target,
        deletable: false,
        data: { kind: "dependency" as const, label: link.objects.join(", ") },
      }));
  }, [derived, storedLinks]);
}
