import { useEffect, type RefObject } from "react";
import { WHEEL_GESTURE_PAUSE_MS, hasScrollRoom, isMomentum, mainWheelAxis } from "../domain/wheelGesture";
import { cancelFlight, lastFlightDepartureAt } from "./canvasFlight";

/** What the current wheel gesture acts on: the canvas, some scrollable
 *  content of a block, or nothing (a leftover of a gesture already answered). */
type GestureOwner = HTMLElement | "canvas" | "nobody";

const SCROLLABLE_OVERFLOW = ["auto", "scroll"];

/** The content under the pointer that this movement would scroll, looked for
 *  only inside the selected block. */
function scrollableUnderPointer(event: WheelEvent): HTMLElement | null {
  if (!(event.target instanceof Element)) return null;
  const block = event.target.closest(".react-flow__node.selected");
  if (!block) return null;
  const { axis, delta } = mainWheelAxis(event);
  for (let element: Element | null = event.target; element && element !== block; element = element.parentElement) {
    if (!(element instanceof HTMLElement)) continue;
    const style = getComputedStyle(element);
    const isScrollable = SCROLLABLE_OVERFLOW.includes(axis === "x" ? style.overflowX : style.overflowY);
    const extent =
      axis === "x"
        ? { offset: element.scrollLeft, contentSize: element.scrollWidth, visibleSize: element.clientWidth }
        : { offset: element.scrollTop, contentSize: element.scrollHeight, visibleSize: element.clientHeight };
    if (isScrollable && hasScrollRoom(extent, delta)) return element;
  }
  return null;
}

/**
 * Decides, once per wheel gesture, whether it scrolls the content of the
 * selected block or moves the canvas, and sticks to it until the wheel rests:
 * a pan never gets caught by a block passing under the pointer, and reaching
 * the end of a result never makes the canvas jump.
 *
 * Ctrl/⌘ + wheel and trackpad pinches always zoom the canvas. React Flow's own
 * `nowheel` class is not used because it blocks those too.
 */
export function useWheelRouting(canvasRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let owner: GestureOwner = "canvas";
    let lastWheelAt = -Infinity;
    let lastDelta = 0;

    const routeWheel = (event: WheelEvent) => {
      const isSameGesture = event.timeStamp - lastWheelAt < WHEEL_GESTURE_PAUSE_MS;
      // Trackpad momentum outlives the fingers: it must not undo a jump asked for since.
      const { delta } = mainWheelAxis(event);
      const isAfterJump = owner === "nobody" || lastFlightDepartureAt() > lastWheelAt;
      const isLeftover = isSameGesture && isAfterJump && isMomentum(lastDelta, delta);
      lastWheelAt = event.timeStamp;
      lastDelta = delta;

      if (isLeftover) {
        owner = "nobody";
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      cancelFlight();
      if (event.ctrlKey || event.metaKey) {
        owner = "canvas";
        return;
      }
      const hasLeftOwner = owner instanceof HTMLElement && !owner.contains(event.target as Node);
      if (!isSameGesture || hasLeftOwner || owner === "nobody") owner = scrollableUnderPointer(event) ?? "canvas";
      // The browser scrolls the content by itself; only keep the canvas still.
      if (owner !== "canvas") event.stopPropagation();
    };

    // Capture: ahead of React Flow's own listener, deeper in the tree.
    canvas.addEventListener("wheel", routeWheel, { capture: true, passive: false });
    return () => canvas.removeEventListener("wheel", routeWheel, { capture: true });
  }, [canvasRef]);
}
