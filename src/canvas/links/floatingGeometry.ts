/**
 * Geometry for "floating" links: instead of leaving from a fixed handle, a
 * link leaves and enters each block on the side facing the other block, at
 * the point where the line between the two centres crosses the block border.
 * Links therefore stay short and readable however the blocks are arranged.
 */
import { Position, type InternalNode } from "@xyflow/react";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FloatingEnds {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  sourcePosition: Position;
  targetPosition: Position;
}

export function nodeRect(node: InternalNode): Rect {
  const { x, y } = node.internals.positionAbsolute;
  return {
    x,
    y,
    width: node.measured.width ?? node.width ?? 0,
    height: node.measured.height ?? node.height ?? 0,
  };
}

function center(rect: Rect) {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** Where the segment from `from`'s centre towards `toward` leaves `from`'s border. */
export function borderIntersection(from: Rect, toward: { x: number; y: number }) {
  const origin = center(from);
  const deltaX = toward.x - origin.x;
  const deltaY = toward.y - origin.y;
  if (deltaX === 0 && deltaY === 0) return origin;
  const halfWidth = from.width / 2;
  const halfHeight = from.height / 2;
  // Scale the direction vector so it just touches the nearest border.
  const scale = 1 / Math.max(Math.abs(deltaX) / halfWidth, Math.abs(deltaY) / halfHeight);
  return { x: origin.x + deltaX * scale, y: origin.y + deltaY * scale };
}

/** Which side of `rect` the border point lies on. */
export function sideOf(rect: Rect, point: { x: number; y: number }): Position {
  const EDGE_TOLERANCE = 1;
  if (Math.abs(point.x - rect.x) <= EDGE_TOLERANCE) return Position.Left;
  if (Math.abs(point.x - (rect.x + rect.width)) <= EDGE_TOLERANCE) return Position.Right;
  if (Math.abs(point.y - rect.y) <= EDGE_TOLERANCE) return Position.Top;
  return Position.Bottom;
}

export function floatingEnds(source: Rect, target: Rect): FloatingEnds {
  const sourcePoint = borderIntersection(source, center(target));
  const targetPoint = borderIntersection(target, center(source));
  return {
    sourceX: sourcePoint.x,
    sourceY: sourcePoint.y,
    targetX: targetPoint.x,
    targetY: targetPoint.y,
    sourcePosition: sideOf(source, sourcePoint),
    targetPosition: sideOf(target, targetPoint),
  };
}
