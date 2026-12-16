/**
 * Dependency links derived from the blocks' SQL: block B depends on block A
 * when B uses an object (table, view…) that A creates.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { analyzeSqlObjects } from "./sqlObjects";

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

export function deriveDependencyLinks(blocks: readonly BlockSql[]): DependencyLink[] {
  const analyses = blocks.map((block) => ({ id: block.id, ...analyzeSqlObjects(block.sql) }));

  const creatorsByObject = new Map<string, string[]>();
  for (const analysis of analyses) {
    for (const objectName of analysis.creates) {
      creatorsByObject.set(objectName, [...(creatorsByObject.get(objectName) ?? []), analysis.id]);
    }
  }

  const objectsByPair = new Map<string, DependencyLink>();
  for (const analysis of analyses) {
    for (const objectName of analysis.uses) {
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
