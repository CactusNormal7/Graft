import { describe, expect, it } from "vitest";
import { createSqlNode, type SqlNode } from "./canvasModel";
import { restoreStructure, structureSignature } from "./canvasHistory";

const block = (sql: string, x = 0): SqlNode => ({
  ...createSqlNode({ x, y: 0 }, { title: "b", blockType: "query", sql }),
  id: "b1",
});

describe("canvas history", () => {
  it("sees moves and renames, not typing or results", () => {
    const before = structureSignature({ nodes: [block("SELECT 1")], edges: [] });
    expect(structureSignature({ nodes: [block("SELECT 2")], edges: [] })).toBe(before);
    expect(structureSignature({ nodes: [block("SELECT 1", 300)], edges: [] })).not.toBe(before);
    const renamed = { ...block("SELECT 1"), data: { ...block("SELECT 1").data, title: "Report" } };
    expect(structureSignature({ nodes: [renamed], edges: [] })).not.toBe(before);
  });

  it("restores positions but keeps today's SQL, and brings removed nodes back whole", () => {
    const moved = { ...block("SELECT 2", 300), selected: true };
    const restored = restoreStructure({ nodes: [block("SELECT 1")], edges: [] }, { nodes: [moved], edges: [] });
    expect(restored.nodes[0].position).toEqual({ x: 0, y: 0 });
    expect(restored.nodes[0].data.sql).toBe("SELECT 2");
    expect(restored.nodes[0].selected).toBe(true);

    const comeBack = restoreStructure({ nodes: [block("SELECT 1")], edges: [] }, { nodes: [], edges: [] });
    expect(comeBack.nodes[0].data.sql).toBe("SELECT 1");
  });
});
