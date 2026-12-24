/**
 * Where the canvas looks: the viewport that centres a block at a readable
 * size, fits a page, or zooms around a point, and what a viewport shows.
 *
 * Coordinates follow React Flow: a canvas point `p` is drawn at
 * `p * zoom + (x, y)` in the pane.
 *
 * Pure module: no React, no store, no Tauri.
 */
export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface PaneSize {
  width: number;
  height: number;
}

export type Rectangle = Point & PaneSize;

export type ZoomDirection = "in" | "out";

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 2;

const ZOOM_STEP = 1.2;
/** Below this, the SQL of a block is no longer comfortable to read. */
const READABLE_ZOOM = 0.75;
/** A block larger than the pane may shrink down to this to fit. */
const LARGE_BLOCK_ZOOM = 0.5;
/** Nothing is enlarged past its real size just to fill the pane. */
const NATURAL_ZOOM = 1;
/** Share of the pane kept empty around what is framed. */
const FRAME_MARGIN = 0.1;
/** A sliver of a block at the edge of the pane does not count as seen. */
const VISIBLE_EDGE = 24;
/** Space left between the edge of the pane and a block just brought back from it. */
const NUDGE_MARGIN = 24;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function centreOf(area: Rectangle): Point {
  return { x: area.x + area.width / 2, y: area.y + area.height / 2 };
}

/** The smallest rectangle holding all of `areas`; null when there are none. */
export function boundsOf(areas: Rectangle[]): Rectangle | null {
  if (areas.length === 0) return null;
  const left = Math.min(...areas.map((area) => area.x));
  const top = Math.min(...areas.map((area) => area.y));
  const right = Math.max(...areas.map((area) => area.x + area.width));
  const bottom = Math.max(...areas.map((area) => area.y + area.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The viewport showing canvas point `point` in the middle of the pane. */
export function viewportCentredOn(point: Point, pane: PaneSize, zoom: number): Viewport {
  return { x: pane.width / 2 - point.x * zoom, y: pane.height / 2 - point.y * zoom, zoom };
}

/** The canvas point drawn in the middle of the pane. */
export function canvasPointAtPaneCentre(viewport: Viewport, pane: PaneSize): Point {
  return {
    x: (pane.width / 2 - viewport.x) / viewport.zoom,
    y: (pane.height / 2 - viewport.y) / viewport.zoom,
  };
}

function zoomFitting(area: Rectangle, pane: PaneSize): number {
  const available = 1 - 2 * FRAME_MARGIN;
  return Math.min((pane.width * available) / area.width, (pane.height * available) / area.height);
}

/** The whole of `area`, centred. */
export function viewportFitting(area: Rectangle, pane: PaneSize): Viewport {
  return viewportCentredOn(centreOf(area), pane, clamp(zoomFitting(area, pane), MIN_ZOOM, NATURAL_ZOOM));
}

/** One block, centred and readable. A zoom that already does both is kept, so
 *  going from block to block does not change the scale. */
export function viewportReading(area: Rectangle, pane: PaneSize, currentZoom: number): Viewport {
  const fittingZoom = zoomFitting(area, pane);
  const isCurrentZoomFine = currentZoom >= READABLE_ZOOM && currentZoom <= fittingZoom;
  const zoom = isCurrentZoomFine ? currentZoom : clamp(fittingZoom, LARGE_BLOCK_ZOOM, NATURAL_ZOOM);
  return viewportCentredOn(centreOf(area), pane, zoom);
}

/** Zoom to `zoom`, keeping what is under `anchor` (a pane position) in place. */
export function zoomedAround(viewport: Viewport, anchor: Point, zoom: number): Viewport {
  const nextZoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const scale = nextZoom / viewport.zoom;
  return {
    x: anchor.x - (anchor.x - viewport.x) * scale,
    y: anchor.y - (anchor.y - viewport.y) * scale,
    zoom: nextZoom,
  };
}

export function zoomStepFrom(zoom: number, direction: ZoomDirection): number {
  return clamp(direction === "in" ? zoom * ZOOM_STEP : zoom / ZOOM_STEP, MIN_ZOOM, MAX_ZOOM);
}

/** Where the edges of `area` are drawn in the pane. */
function drawnEdges(area: Rectangle, viewport: Viewport) {
  const left = area.x * viewport.zoom + viewport.x;
  const top = area.y * viewport.zoom + viewport.y;
  return { left, top, right: left + area.width * viewport.zoom, bottom: top + area.height * viewport.zoom };
}

/** Whether no part of `area` is cut by the edge of the pane. */
export function isWhollyInView(area: Rectangle, viewport: Viewport, pane: PaneSize): boolean {
  const { left, top, right, bottom } = drawnEdges(area, viewport);
  return left >= 0 && top >= 0 && right <= pane.width && bottom <= pane.height;
}

/** How far to move `start`–`end` for it to be inside a pane of this length. */
function nudgeInto(start: number, end: number, paneLength: number): number {
  if (start < NUDGE_MARGIN) return NUDGE_MARGIN - start;
  return Math.min(0, paneLength - NUDGE_MARGIN - end);
}

/** The shortest move showing the whole of `area` at the same zoom; null when
 *  it is too large for the pane. */
export function viewportNudgedTo(area: Rectangle, viewport: Viewport, pane: PaneSize): Viewport | null {
  const { left, top, right, bottom } = drawnEdges(area, viewport);
  const fits = right - left <= pane.width - 2 * NUDGE_MARGIN && bottom - top <= pane.height - 2 * NUDGE_MARGIN;
  if (!fits) return null;
  return {
    x: viewport.x + nudgeInto(left, right, pane.width),
    y: viewport.y + nudgeInto(top, bottom, pane.height),
    zoom: viewport.zoom,
  };
}

/** Whether enough of `area` is in the pane to be noticed. */
export function isInView(area: Rectangle, viewport: Viewport, pane: PaneSize): boolean {
  const { left, top, right, bottom } = drawnEdges(area, viewport);
  return (
    right > VISIBLE_EDGE && bottom > VISIBLE_EDGE && left < pane.width - VISIBLE_EDGE && top < pane.height - VISIBLE_EDGE
  );
}

/** Of `areas`, the one whose centre is closest to the middle of the pane. */
export function nearestToPaneCentre<Area extends Rectangle>(
  areas: Area[],
  viewport: Viewport,
  pane: PaneSize,
): Area | undefined {
  const middle = canvasPointAtPaneCentre(viewport, pane);
  const distanceTo = (area: Area) => Math.hypot(centreOf(area).x - middle.x, centreOf(area).y - middle.y);
  return areas.reduce<Area | undefined>(
    (nearest, area) => (nearest && distanceTo(nearest) <= distanceTo(area) ? nearest : area),
    undefined,
  );
}
