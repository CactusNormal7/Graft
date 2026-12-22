import { describe, expect, it } from "vitest";
import { createLink, createSqlNode, type AnyNode, type GroupNode } from "./canvasModel";
import { copyNodes, pasteNodes } from "./canvasClipboard";

const block = (id: string, x: number, parentId?: string): AnyNode => {
  const node = createSqlNode({ x, y: 0 }, { title: id, blockType: "query", sql: `SELECT '${id}'` });
  const result = { columns: ["x"], rows: [[1]], rows_affected: 0, elapsed_ms: 1 };
  return { ...node, id, parentId, data: { ...node.data, status: "success", result } };
};
const zone: GroupNode = {
  id: "zone",
  type: "group",
  position: { x: 1000, y: 1000 },
  data: { title: "Zone", color: "#6ea8fe" },
};

describe("canvas clipboard", () => {
  it("copies the selection without results, with the links between copied blocks", () => {
    const nodes = [block("a", 0), block("b", 600), block("c", 1200)];
    const edges = [createLink("flow", "a", "b"), createLink("flow", "b", "c")];
    const clipboard = copyNodes(nodes, edges, new Set(["a", "b"]))!;
    expect(clipboard.nodes.map((node) => node.id)).toEqual(["a", "b"]);
    expect(clipboard.nodes[0].data).toMatchObject({ sql: "SELECT 'a'", status: "idle", result: null });
    expect(clipboard.links).toEqual([{ source: "a", target: "b", label: undefined }]);
  });

  it("brings a zone's children, and frees a child copied without its zone", () => {
    const nodes = [zone, block("inside", 40, "zone")];
    expect(copyNodes(nodes, [], new Set(["zone"]))!.nodes.map((node) => node.parentId)).toEqual([undefined, "zone"]);
    const alone = copyNodes(nodes, [], new Set(["inside"]))!.nodes[0];
    expect(alone.parentId).toBeUndefined();
    expect(alone.position).toEqual({ x: 1040, y: 1000 });
  });

  it("pastes fresh, selected copies with their links rewired", () => {
    const clipboard = copyNodes(
      [zone, block("a", 40, "zone"), block("b", 0)],
      [createLink("flow", "a", "b")],
      new Set(["zone", "b"]),
    )!;
    const pasted = pasteNodes(clipboard, { x: 40, y: 40 });
    const [pastedZone, pastedA, pastedB] = pasted.nodes;
    expect(pasted.nodes.every((node) => node.selected && !["zone", "a", "b"].includes(node.id))).toBe(true);
    expect(pastedZone.position).toEqual({ x: 1040, y: 1040 });
    expect(pastedA.parentId).toBe(pastedZone.id);
    expect(pastedA.position).toEqual({ x: 40, y: 0 });
    expect(pasted.edges.map((edge) => [edge.source, edge.target])).toEqual([[pastedA.id, pastedB.id]]);
  });
});
