import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  canvasPointAtPaneCentre,
  boundsOf,
  centreOf,
  isInView,
  isWhollyInView,
  nearestToPaneCentre,
  viewportFitting,
  viewportNudgedTo,
  viewportReading,
  zoomStepFrom,
  zoomedAround,
  type Point,
  type Rectangle,
  type Viewport,
} from "./canvasViewport";

const PANE = { width: 1000, height: 700 };
const BLOCK: Rectangle = { x: 2000, y: -500, width: 520, height: 300 };

const drawnAt = (point: Point, viewport: Viewport) => ({
  x: point.x * viewport.zoom + viewport.x,
  y: point.y * viewport.zoom + viewport.y,
});

describe("viewportReading", () => {
  it("centres the block at its real size when coming from far out", () => {
    const viewport = viewportReading(BLOCK, PANE, 0.2);
    expect(viewport.zoom).toBe(1);
    expect(drawnAt(centreOf(BLOCK), viewport)).toEqual({ x: 500, y: 350 });
  });

  it("keeps a zoom that is already readable, and centres all the same", () => {
    const viewport = viewportReading(BLOCK, PANE, 1.3);
    expect(viewport.zoom).toBe(1.3);
    expect(drawnAt(centreOf(BLOCK), viewport).x).toBeCloseTo(500);
  });

  it("zooms back out when the block would overflow the pane", () => {
    expect(viewportReading(BLOCK, PANE, 2).zoom).toBe(1);
  });

  it("shrinks a large block to fit, but never past half its size", () => {
    expect(viewportReading({ ...BLOCK, height: 800 }, PANE, 1).zoom).toBeCloseTo(0.7);
    expect(viewportReading({ ...BLOCK, height: 5000 }, PANE, 1).zoom).toBe(0.5);
  });
});

describe("viewportNudgedTo", () => {
  const AT_ORIGIN: Viewport = { x: 0, y: 0, zoom: 1 };

  it("pushes a block cut by the edge just inside, on that side only", () => {
    const block = { x: 800, y: 100, width: 520, height: 300 };
    expect(isWhollyInView(block, AT_ORIGIN, PANE)).toBe(false);
    const viewport = viewportNudgedTo(block, AT_ORIGIN, PANE)!;
    expect(isWhollyInView(block, viewport, PANE)).toBe(true);
    expect(viewport).toEqual({ x: 1000 - 24 - 1320, y: 0, zoom: 1 });
  });

  it("brings back what is cut on the top left", () => {
    const viewport = viewportNudgedTo({ x: -50, y: -10, width: 100, height: 100 }, AT_ORIGIN, PANE);
    expect(viewport).toEqual({ x: 74, y: 34, zoom: 1 });
  });

  it("gives up on what is larger than the pane", () => {
    expect(viewportNudgedTo({ x: 0, y: 0, width: 990, height: 300 }, AT_ORIGIN, PANE)).toBeNull();
  });
});

describe("viewportFitting", () => {
  it("shows every corner of a wide page", () => {
    const page = { x: -100, y: 40, width: 4000, height: 1500 };
    const viewport = viewportFitting(page, PANE);
    const topLeft = drawnAt(page, viewport);
    const bottomRight = drawnAt({ x: page.x + page.width, y: page.y + page.height }, viewport);
    expect(topLeft.x).toBeGreaterThan(0);
    expect(topLeft.y).toBeGreaterThan(0);
    expect(bottomRight.x).toBeLessThan(PANE.width);
    expect(bottomRight.y).toBeLessThan(PANE.height);
  });

  it("shows a wide page whole even in a narrow window", () => {
    const narrowPane = { width: 550, height: 480 };
    expect(viewportFitting({ x: 0, y: 0, width: 6000, height: 2000 }, narrowPane).zoom * 6000).toBeLessThan(550);
  });

  it("does not enlarge a lone block, nor go below the canvas minimum", () => {
    expect(viewportFitting({ ...BLOCK, width: 100, height: 100 }, PANE).zoom).toBe(1);
    expect(viewportFitting({ ...BLOCK, width: 1e6 }, PANE).zoom).toBe(MIN_ZOOM);
  });
});

describe("canvasPointAtPaneCentre", () => {
  it("answers the point a viewport is centred on", () => {
    const centre = canvasPointAtPaneCentre({ x: PANE.width / 2 - 420 * 0.6, y: PANE.height / 2 + 90 * 0.6, zoom: 0.6 }, PANE);
    expect(centre.x).toBeCloseTo(420);
    expect(centre.y).toBeCloseTo(-90);
  });
});

describe("zoomedAround", () => {
  it("keeps the canvas point under the anchor in place", () => {
    const viewport = { x: -300, y: 120, zoom: 0.8 };
    const anchor = { x: 640, y: 200 };
    const under = { x: (anchor.x - viewport.x) / viewport.zoom, y: (anchor.y - viewport.y) / viewport.zoom };
    const zoomed = drawnAt(under, zoomedAround(viewport, anchor, 1.5));
    expect(zoomed.x).toBeCloseTo(anchor.x);
    expect(zoomed.y).toBeCloseTo(anchor.y);
  });

  it("does not move at all once the zoom limit is reached", () => {
    const viewport = { x: -300, y: 120, zoom: MAX_ZOOM };
    expect(zoomedAround(viewport, { x: 640, y: 200 }, 5)).toEqual(viewport);
  });
});

describe("zoomStepFrom", () => {
  it("undoes a step in with a step out, and stops at the limits", () => {
    expect(zoomStepFrom(zoomStepFrom(0.5, "in"), "out")).toBeCloseTo(0.5);
    expect(zoomStepFrom(1.9, "in")).toBe(MAX_ZOOM);
    expect(zoomStepFrom(MIN_ZOOM * 1.1, "out")).toBe(MIN_ZOOM);
  });
});

describe("isInView", () => {
  const area = { x: 0, y: 0, width: 520, height: 300 };

  it("sees a block partly in the pane", () => {
    expect(isInView(area, { x: -400, y: 0, zoom: 1 }, PANE)).toBe(true);
  });

  it("ignores a block outside the pane, or a sliver of it at the edge", () => {
    expect(isInView(area, { x: 0, y: 900, zoom: 1 }, PANE)).toBe(false);
    expect(isInView(area, { x: -510, y: 0, zoom: 1 }, PANE)).toBe(false);
  });
});

describe("nearestToPaneCentre", () => {
  it("measures from the middle of the pane, whatever the zoom", () => {
    const left = { ...BLOCK, x: 0, y: 0 };
    const right = { ...BLOCK, x: 3000, y: 0 };
    expect(nearestToPaneCentre([left, right], { x: 0, y: 0, zoom: 1 }, PANE)).toBe(left);
    expect(nearestToPaneCentre([left, right], { x: -2000, y: 0, zoom: 1 }, PANE)).toBe(right);
    expect(nearestToPaneCentre([], { x: 0, y: 0, zoom: 1 }, PANE)).toBeUndefined();
  });
});

describe("boundsOf", () => {
  it("wraps every area, and answers null for an empty page", () => {
    expect(boundsOf([BLOCK, { x: 0, y: 0, width: 10, height: 10 }])).toEqual({ x: 0, y: -500, width: 2520, height: 510 });
    expect(boundsOf([])).toBeNull();
  });
});
