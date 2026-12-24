import { describe, expect, it } from "vitest";
import { hasScrollRoom, isMomentum, mainWheelAxis } from "./wheelGesture";

describe("hasScrollRoom", () => {
  const long = { offset: 0, contentSize: 900, visibleSize: 200 };

  it("scrolls down from the top but not up", () => {
    expect(hasScrollRoom(long, 100)).toBe(true);
    expect(hasScrollRoom(long, -100)).toBe(false);
  });

  it("stops at the end, even when the offset is off by a fraction of a pixel", () => {
    expect(hasScrollRoom({ ...long, offset: 699.5 }, 100)).toBe(false);
    expect(hasScrollRoom({ ...long, offset: 699.5 }, -100)).toBe(true);
  });

  it("never scrolls content that fits", () => {
    expect(hasScrollRoom({ offset: 0, contentSize: 200, visibleSize: 200 }, 100)).toBe(false);
  });
});

describe("mainWheelAxis", () => {
  it("follows the larger movement of a trackpad", () => {
    expect(mainWheelAxis({ deltaX: 3, deltaY: -40, shiftKey: false })).toEqual({ axis: "y", delta: -40 });
    expect(mainWheelAxis({ deltaX: 50, deltaY: 4, shiftKey: false })).toEqual({ axis: "x", delta: 50 });
  });

  it("turns a mouse wheel sideways with Shift", () => {
    expect(mainWheelAxis({ deltaX: 0, deltaY: 100, shiftKey: true })).toEqual({ axis: "x", delta: 100 });
  });
});

describe("isMomentum", () => {
  it("recognizes a fading movement, down to its repeated last pixels", () => {
    expect(isMomentum(-60, -48)).toBe(true);
    expect(isMomentum(1, 1)).toBe(true);
  });

  it("does not take a turning mouse wheel or a new push for momentum", () => {
    expect(isMomentum(100, 100)).toBe(false);
    expect(isMomentum(20, 55)).toBe(false);
  });
});
