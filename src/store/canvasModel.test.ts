import { describe, expect, it } from "vitest";
import { BLOCK_SIZE, NOTE_SIZE, adjacentSqlBlock, createSqlNode, findClearSpot, nodeArea, noteSizeForText, type GroupNode } from "./canvasModel";

const blockAt = (x: number, y: number) => createSqlNode({ x, y }, { title: "b", blockType: "query", sql: "" });

describe("findClearSpot", () => {
  it("keeps the wanted spot when nothing is there", () => {
    expect(findClearSpot({ x: 0, y: 0 }, BLOCK_SIZE, [blockAt(1000, 0)])).toEqual({ x: 0, y: 0 });
  });

  it("slides below every block the new one would cover, in the same column", () => {
    const nodes = [blockAt(0, 0), blockAt(100, BLOCK_SIZE.height + 50)];
    expect(findClearSpot({ x: 50, y: 0 }, BLOCK_SIZE, nodes)).toEqual({ x: 50, y: 2 * BLOCK_SIZE.height + 90 });
  });
});

describe("adjacentSqlBlock", () => {
  const topLeft = blockAt(0, 0);
  const topRight = blockAt(600, 10);
  const below = blockAt(0, 500);
  const nodes = [below, topRight, topLeft];

  it("walks the blocks in reading order: rows top to bottom, left to right", () => {
    expect(adjacentSqlBlock(nodes, topLeft.id, "next")).toBe(topRight);
    expect(adjacentSqlBlock(nodes, topRight.id, "next")).toBe(below);
    expect(adjacentSqlBlock(nodes, below.id, "previous")).toBe(topRight);
  });

  it("starts at either end without a current block and stops past them", () => {
    expect(adjacentSqlBlock(nodes, null, "next")).toBe(topLeft);
    expect(adjacentSqlBlock(nodes, null, "previous")).toBe(below);
    expect(adjacentSqlBlock(nodes, below.id, "next")).toBeUndefined();
  });
});

describe("nodeArea", () => {
  const zone: GroupNode = {
    id: "zone",
    type: "group",
    position: { x: 1000, y: 200 },
    width: 480,
    height: 340,
    data: { title: "Zone", color: "#6ea8fe", width: 480, height: 340 },
  };

  it("places a block of a zone from the canvas origin", () => {
    const block = { ...blockAt(20, 60), parentId: zone.id };
    expect(nodeArea(block, [zone, block], [])).toEqual({ x: 1020, y: 260, ...BLOCK_SIZE });
  });

  it("knows a collapsed block is header-sized before it is drawn", () => {
    const block = blockAt(0, 0);
    const collapsed = { ...block, height: undefined, data: { ...block.data, collapsed: true, height: undefined } };
    expect(nodeArea(collapsed, [collapsed], []).height).toBe(44);
    expect(nodeArea({ ...collapsed, measured: { width: 520, height: 46 } }, [collapsed], []).height).toBe(46);
  });
});

describe("noteSizeForText", () => {
  it("keeps the default height for a short text and grows with long lines", () => {
    expect(noteSizeForText("one line").height).toBe(NOTE_SIZE.height);
    const long = noteSizeForText(Array.from({ length: 12 }, () => "x".repeat(150)).join("\n"));
    expect(long.height).toBeGreaterThan(NOTE_SIZE.height);
  });

  it("caps the height: a longer report scrolls", () => {
    expect(noteSizeForText("line\n".repeat(500)).height).toBe(520);
  });
});
