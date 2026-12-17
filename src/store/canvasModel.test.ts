import { describe, expect, it } from "vitest";
import { BLOCK_SIZE, createSqlNode, findClearSpot } from "./canvasModel";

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
