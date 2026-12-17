import { describe, expect, it } from "vitest";
import { MIN_DISTRIBUTION_GAP, arrangeBoxes, type Box } from "./nodeArrangement";

const box = (id: string, x: number, y: number, width = 100, height = 50): Box => ({ id, x, y, width, height });

describe("arrangeBoxes", () => {
  it("aligns left or top edges on the outermost one", () => {
    const boxes = [box("a", 30, 0), box("b", 10, 200)];
    expect(arrangeBoxes(boxes, "align-left")).toEqual(
      new Map([
        ["a", { x: 10, y: 0 }],
        ["b", { x: 10, y: 200 }],
      ]),
    );
    expect(arrangeBoxes(boxes, "align-top").get("b")).toEqual({ x: 10, y: 0 });
  });

  it("spreads boxes with one even gap across their current extent, keeping their order", () => {
    const boxes = [box("c", 1000, 0), box("a", 0, 5), box("b", 150, 9)];
    const positions = arrangeBoxes(boxes, "distribute-horizontally");
    expect(positions.get("a")).toEqual({ x: 0, y: 5 });
    expect(positions.get("b")).toEqual({ x: 500, y: 9 });
    expect(positions.get("c")).toEqual({ x: 1000, y: 0 });
  });

  it("never spreads overlapping boxes closer than the minimum gap", () => {
    const positions = arrangeBoxes([box("a", 0, 0), box("b", 0, 20)], "distribute-vertically");
    expect(positions.get("a")).toEqual({ x: 0, y: 0 });
    expect(positions.get("b")).toEqual({ x: 0, y: 50 + MIN_DISTRIBUTION_GAP });
  });
});
