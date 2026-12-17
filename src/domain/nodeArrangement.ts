/**
 * Tidy a selection of canvas nodes: line them up on a common edge, or spread
 * them with even gaps. Works on absolute rectangles; the caller converts the
 * answer back to each node's own coordinates.
 *
 * Pure module: no React, no store, no Tauri.
 */

export type Arrangement = "align-left" | "align-top" | "distribute-horizontally" | "distribute-vertically";

export const ARRANGEMENT_LABEL: Record<Arrangement, string> = {
  "align-left": "Align left edges",
  "align-top": "Align top edges",
  "distribute-horizontally": "Distribute horizontally",
  "distribute-vertically": "Distribute vertically",
};

export interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Spreading never brings two nodes closer than this, so none overlap. */
export const MIN_DISTRIBUTION_GAP = 40;

/** New top-left corner of every box, by id. */
export function arrangeBoxes(boxes: readonly Box[], arrangement: Arrangement): Map<string, Point> {
  if (arrangement === "align-left") {
    const left = Math.min(...boxes.map((box) => box.x));
    return new Map(boxes.map((box) => [box.id, { x: left, y: box.y }]));
  }
  if (arrangement === "align-top") {
    const top = Math.min(...boxes.map((box) => box.y));
    return new Map(boxes.map((box) => [box.id, { x: box.x, y: top }]));
  }
  if (arrangement === "distribute-horizontally") {
    const starts = distributedStarts(boxes.map((box) => ({ id: box.id, start: box.x, length: box.width })));
    return new Map(boxes.map((box) => [box.id, { x: starts.get(box.id)!, y: box.y }]));
  }
  const starts = distributedStarts(boxes.map((box) => ({ id: box.id, start: box.y, length: box.height })));
  return new Map(boxes.map((box) => [box.id, { x: box.x, y: starts.get(box.id)! }]));
}

interface Span {
  id: string;
  start: number;
  length: number;
}

/** Keep the first span in place and lay the others after it, in their
 *  current order, with one even gap that fills the current extent. */
function distributedStarts(spans: Span[]): Map<string, number> {
  const ordered = [...spans].sort((first, second) => first.start - second.start);
  if (ordered.length < 2) return new Map(ordered.map((span) => [span.id, span.start]));
  const first = ordered[0];
  const extentEnd = Math.max(...ordered.map((span) => span.start + span.length));
  const totalLength = ordered.reduce((sum, span) => sum + span.length, 0);
  const evenGap = (extentEnd - first.start - totalLength) / (ordered.length - 1);
  const gap = Math.max(evenGap, MIN_DISTRIBUTION_GAP);

  const starts = new Map<string, number>();
  let cursor = first.start;
  for (const span of ordered) {
    starts.set(span.id, cursor);
    cursor += span.length + gap;
  }
  return starts;
}
