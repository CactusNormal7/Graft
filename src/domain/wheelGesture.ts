/**
 * Who a wheel gesture belongs to: the canvas (it pans) or the scrollable
 * content of the selected block (it scrolls).
 *
 * Pure module: no React, no store, no Tauri.
 */

/** Wheel events closer than this belong to one gesture, trackpad momentum included. */
export const WHEEL_GESTURE_PAUSE_MS = 200;
/** Browsers round scroll offsets: less than a pixel left means the end. */
const SCROLL_END_TOLERANCE = 1;

/** Below this, momentum may repeat the same movement while it dies out. */
const MOMENTUM_TAIL = 10;

export interface ScrollAxis {
  /** Current scroll offset, content size and visible size along the axis. */
  offset: number;
  contentSize: number;
  visibleSize: number;
}

/** Whether content can still scroll by a wheel movement of sign `delta`. */
export function hasScrollRoom({ offset, contentSize, visibleSize }: ScrollAxis, delta: number): boolean {
  if (delta < 0) return offset > SCROLL_END_TOLERANCE;
  if (delta > 0) return contentSize - visibleSize - offset > SCROLL_END_TOLERANCE;
  return false;
}

export interface WheelMovement {
  deltaX: number;
  deltaY: number;
  shiftKey: boolean;
}

/** The main axis of a wheel movement; Shift turns a mouse wheel sideways. */
export function mainWheelAxis({ deltaX, deltaY, shiftKey }: WheelMovement): { axis: "x" | "y"; delta: number } {
  if (shiftKey && deltaX === 0) return { axis: "x", delta: deltaY };
  return Math.abs(deltaX) > Math.abs(deltaY) ? { axis: "x", delta: deltaX } : { axis: "y", delta: deltaY };
}

/** Whether a wheel movement looks like trackpad momentum, which only ever
 *  fades, rather than fingers or a mouse wheel still at work. */
export function isMomentum(previousDelta: number, delta: number): boolean {
  return Math.abs(delta) < Math.abs(previousDelta) || Math.abs(delta) <= MOMENTUM_TAIL;
}
