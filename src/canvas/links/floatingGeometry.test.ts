import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { borderIntersection, floatingEnds, sideOf } from "./floatingGeometry";

const box = (x: number, y: number) => ({ x, y, width: 100, height: 50 });

describe("floating link geometry", () => {
  it("leaves a block on the side facing the other block", () => {
    const ends = floatingEnds(box(0, 0), box(300, 0));
    expect(ends).toMatchObject({
      sourceX: 100,
      sourceY: 25,
      targetX: 300,
      targetY: 25,
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
    });
  });

  it("uses top and bottom sides for stacked blocks", () => {
    const ends = floatingEnds(box(0, 0), box(0, 200));
    expect(ends.sourcePosition).toBe(Position.Bottom);
    expect(ends.targetPosition).toBe(Position.Top);
  });

  it("stays on the border for diagonal directions", () => {
    const rect = box(0, 0);
    const point = borderIntersection(rect, { x: 1000, y: 1000 });
    expect(sideOf(rect, point)).toBe(Position.Bottom);
    expect(point.y).toBe(50);
  });
});
