/**
 * The derived links drawn on the canvas besides the stored ones (flow, result):
 * dependency links read from the blocks' SQL, and the foreign keys between the
 * tables of a schema diagram.
 */
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { deriveDependencyLinks } from "../../domain/dependencies";
import { makeLinkId } from "../../domain/links";
import { deriveForeignKeyLinks } from "../../domain/schemaDiagram";
import { isSqlNode, isTableNode, type LinkEdge } from "../../store/canvasModel";
import { useGraftStore } from "../../store/useGraftStore";

/** Separates a node id from its content in the memo keys (never typed by users). */
const KEY_SEPARATOR = "\u0000";

function splitEntry(entry: string): [string, string, string] {
  const [id, databaseId, content] = entry.split(KEY_SEPARATOR);
  return [id, databaseId, content];
}

/** Ids, databases and SQL of the page's blocks, stable across drags and selections. */
function useBlockSqlEntries(): string[] {
  return useGraftStore(
    useShallow((state) =>
      state.nodes
        .filter(isSqlNode)
        .map((node) => [node.id, node.data.databaseId ?? "", node.data.sql].join(KEY_SEPARATOR)),
    ),
  );
}

/** Ids and table names of the page's table nodes, stable across drags. They
 *  show the explored database's tables, so they belong to it. */
function useTableEntries(): string[] {
  return useGraftStore(
    useShallow((state) =>
      state.nodes
        .filter(isTableNode)
        .map((node) => [node.id, state.activeDatabaseId ?? "", node.data.table].join(KEY_SEPARATOR)),
    ),
  );
}

function tableOfEntry(entry: string): { id: string; databaseId: string; table: string } {
  const [id, databaseId, table] = splitEntry(entry);
  return { id, databaseId, table };
}

export function useDependencyLinks(storedLinks: LinkEdge[], isEnabled: boolean): LinkEdge[] {
  const blockSqlEntries = useBlockSqlEntries();
  const tableEntries = useTableEntries();

  const derived = useMemo(() => {
    if (!isEnabled) return [];
    const blocks = blockSqlEntries.map(splitEntry).map(([id, databaseId, sql]) => ({ id, databaseId, sql }));
    const tables = tableEntries.map(tableOfEntry);
    return deriveDependencyLinks(blocks, tables);
  }, [blockSqlEntries, tableEntries, isEnabled]);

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

/** Foreign keys between the tables drawn on the page, read from the schema. */
export function useForeignKeyLinks(): LinkEdge[] {
  const tableEntries = useTableEntries();
  const dbSchema = useGraftStore((state) => state.dbSchema);

  return useMemo(() => {
    const tables = tableEntries.map(tableOfEntry);
    return deriveForeignKeyLinks(tables, dbSchema).map((link) => ({
      id: makeLinkId("reference", link.source, link.target),
      type: "link" as const,
      source: link.source,
      target: link.target,
      deletable: false,
      data: { kind: "reference" as const, label: link.label },
    }));
  }, [tableEntries, dbSchema]);
}
