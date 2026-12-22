/**
 * Dependency links derived from the blocks' SQL: block B depends on block A
 * when B uses an object (table, view…) or calls a routine that A creates. A table drawn on the
 * canvas (schema diagram) stands for its table: every block using it depends
 * on it.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { analyzeSqlObjects, normalizeObjectName } from "./sqlObjects";

export interface BlockSql {
  id: string;
  sql: string;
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
}

export function deriveDependencyLinks(
  blocks: readonly BlockSql[],
  tableSources: readonly TableSource[] = [],
): DependencyLink[] {
  const analyses = blocks.map((block) => ({ id: block.id, ...analyzeSqlObjects(block.sql) }));

  const creatorsByObject = new Map<string, string[]>();
  for (const source of tableSources) {
    const objectName = normalizeObjectName(source.table);
    creatorsByObject.set(objectName, [...(creatorsByObject.get(objectName) ?? []), source.id]);
  }
  for (const analysis of analyses) {
    for (const objectName of analysis.creates) {
      creatorsByObject.set(objectName, [...(creatorsByObject.get(objectName) ?? []), analysis.id]);
    }
  }

  const objectsByPair = new Map<string, DependencyLink>();
  for (const analysis of analyses) {
    for (const objectName of [...analysis.uses, ...analysis.calls]) {
      for (const creatorId of creatorsByObject.get(objectName) ?? []) {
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
