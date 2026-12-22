/**
 * Schema diagram: tables drawn on the canvas, joined by their foreign keys.
 *
 * A table node stores only the table's name; its columns and keys are read
 * from the introspected schema, so the diagram follows the database.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { TableInfo } from "../types";

export const TABLE_NODE_WIDTH = 260;
/** Header plus padding, then one row per column (see `.table-node` styles). */
const TABLE_HEADER_HEIGHT = 44;
const TABLE_ROW_HEIGHT = 22;
const DIAGRAM_COLUMN_GAP = 120;
const DIAGRAM_ROW_GAP = 48;

export interface TableOnCanvas {
  /** Canvas node id. */
  id: string;
  /** Table name as introspected (`TableInfo.name`). */
  table: string;
}

export interface ForeignKeyLink {
  /** Node of the table holding the foreign key. */
  source: string;
  /** Node of the referenced table. */
  target: string;
  /** `customer_id → id`, one entry per key column. */
  label: string;
}

/** One link per pair of tables on the canvas joined by at least one foreign key. */
export function deriveForeignKeyLinks(tablesOnCanvas: TableOnCanvas[], schema: TableInfo[]): ForeignKeyLink[] {
  const nodeIdByTable = new Map(tablesOnCanvas.map((entry) => [entry.table, entry.id]));
  const links = new Map<string, { source: string; target: string; columns: string[] }>();
  for (const entry of tablesOnCanvas) {
    const table = schema.find((candidate) => candidate.name === entry.table);
    for (const key of table?.foreign_keys ?? []) {
      const targetId = nodeIdByTable.get(key.to_table);
      if (!targetId || targetId === entry.id) continue;
      const pairKey = `${entry.id}->${targetId}`;
      const link = links.get(pairKey) ?? { source: entry.id, target: targetId, columns: [] };
      link.columns.push(`${key.column} → ${key.to_column}`);
      links.set(pairKey, link);
    }
  }
  return [...links.values()].map(({ source, target, columns }) => ({ source, target, label: columns.join(", ") }));
}

export function estimatedTableHeight(table: TableInfo): number {
  return TABLE_HEADER_HEIGHT + table.columns.length * TABLE_ROW_HEIGHT;
}

/**
 * Positions for a whole schema, in columns: tables referencing nothing on the
 * left, each other table one column right of the tables it references, so
 * foreign-key arrows point left. Cycles are cut where they are found.
 */
export function layoutSchemaDiagram(
  tables: TableInfo[],
  origin = { x: 0, y: 0 },
): Map<string, { x: number; y: number }> {
  const tableNames = new Set(tables.map((table) => table.name));
  const levels = new Map<string, number>();
  const levelOf = (table: TableInfo, visiting: Set<string>): number => {
    const known = levels.get(table.name);
    if (known !== undefined) return known;
    visiting.add(table.name);
    const referenced = table.foreign_keys
      .map((key) => key.to_table)
      .filter((name) => tableNames.has(name) && !visiting.has(name) && name !== table.name);
    const level =
      referenced.length === 0
        ? 0
        : 1 +
          Math.max(
            ...referenced.map((name) => levelOf(tables.find((candidate) => candidate.name === name)!, visiting)),
          );
    visiting.delete(table.name);
    levels.set(table.name, level);
    return level;
  };

  const positions = new Map<string, { x: number; y: number }>();
  const nextY = new Map<number, number>();
  for (const table of [...tables].sort((a, b) => a.name.localeCompare(b.name))) {
    const level = levelOf(table, new Set());
    const y = nextY.get(level) ?? origin.y;
    positions.set(table.name, { x: origin.x + level * (TABLE_NODE_WIDTH + DIAGRAM_COLUMN_GAP), y });
    nextY.set(level, y + estimatedTableHeight(table) + DIAGRAM_ROW_GAP);
  }
  return positions;
}
