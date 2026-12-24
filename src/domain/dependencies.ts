/**
 * Dependency links derived from the blocks' SQL: block B depends on block A
 * when B uses an object (table, view…) or calls a routine that A creates. A table drawn on the
 * canvas (schema diagram) stands for its table: every block using it depends
 * on it. Blocks only depend on blocks and tables of their own database: a
 * table of the same name elsewhere is another table.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { analyzeSqlObjects, normalizeObjectName } from "./sqlObjects";

export interface BlockSql {
  id: string;
  sql: string;
  /** The project database it runs on (see projectDatabases); absent: the main one. */
  databaseId?: string;
}

export interface DependencyLink {
  source: string;
  target: string;
  /** Names of the objects the target uses from the source, sorted. */
  objects: string[];
}

/** A table node of the canvas: its node id and the table it shows. */
export interface TableSource {
  id: string;
  table: string;
  databaseId?: string;
}

/** An object as known within one database. */
function objectKey(databaseId: string | undefined, objectName: string): string {
  return `${databaseId ?? ""}\u0000${objectName}`;
}

export function deriveDependencyLinks(
  blocks: readonly BlockSql[],
  tableSources: readonly TableSource[] = [],
): DependencyLink[] {
  const analyses = blocks.map((block) => ({
    id: block.id,
    databaseId: block.databaseId,
    ...analyzeSqlObjects(block.sql),
  }));

  const creatorsByObject = new Map<string, string[]>();
  const addCreator = (key: string, creatorId: string) =>
    creatorsByObject.set(key, [...(creatorsByObject.get(key) ?? []), creatorId]);
  for (const source of tableSources) {
    addCreator(objectKey(source.databaseId, normalizeObjectName(source.table)), source.id);
  }
  for (const analysis of analyses) {
    for (const objectName of analysis.creates) addCreator(objectKey(analysis.databaseId, objectName), analysis.id);
  }

  const objectsByPair = new Map<string, DependencyLink>();
  for (const analysis of analyses) {
    for (const objectName of [...analysis.uses, ...analysis.calls]) {
      for (const creatorId of creatorsByObject.get(objectKey(analysis.databaseId, objectName)) ?? []) {
        if (creatorId === analysis.id) continue;
        const pairKey = `${creatorId}->${analysis.id}`;
        const link = objectsByPair.get(pairKey) ?? {
          source: creatorId,
          target: analysis.id,
          objects: [],
        };
        if (!link.objects.includes(objectName)) link.objects.push(objectName);
        objectsByPair.set(pairKey, link);
      }
    }
  }

  return [...objectsByPair.values()].map((link) => ({ ...link, objects: link.objects.sort() }));
}
