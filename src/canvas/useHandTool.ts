import { useEffect, useState, type RefObject } from "react";
import { isNavigationKeyTarget } from "./canvasKeyTarget";
import { cancelFlight } from "./canvasFlight";

const MIDDLE_BUTTON = 1;

const isButton = (target: EventTarget | null) => target instanceof Element && target.closest("button, a") !== null;

/**
 * Grab the canvas from anywhere, blocks included: hold Space and drag, or drag
 * with the middle button. Answers whether Space is held; the canvas then lets
 * the pointer through its blocks, so React Flow sees a drag of the background.
 */
export function useHandTool(canvasRef: RefObject<HTMLElement | null>): boolean {
  const [isHandActive, setHandActive] = useState(false);

  useEffect(() => {
    // Space presses a button reached with Tab. One that was clicked keeps the
    // focus too, but its user is done with it and expects to grab the canvas.
    let isFocusFromTab = false;
    const notePointer = () => {
      isFocusFromTab = false;
    };

    const pressSpace = (event: KeyboardEvent) => {
      if (event.key === "Tab") isFocusFromTab = true;
      if (event.code !== "Space" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!isNavigationKeyTarget(event.target) || (isFocusFromTab && isButton(event.target))) return;
      // Neither a click on the focused button nor React Flow's "select this node".
      event.preventDefault();
      event.stopPropagation();
      setHandActive(true);
    };
    const releaseSpace = (event: KeyboardEvent) => {
      if (event.code === "Space") setHandActive(false);
    };
    const release = () => setHandActive(false);

    window.addEventListener("keydown", pressSpace, { capture: true });
    window.addEventListener("keyup", releaseSpace, { capture: true });
    window.addEventListener("blur", release);
    window.addEventListener("mousedown", notePointer, { capture: true });
    return () => {
      window.removeEventListener("keydown", pressSpace, { capture: true });
      window.removeEventListener("keyup", releaseSpace, { capture: true });
      window.removeEventListener("blur", release);
      window.removeEventListener("mousedown", notePointer, { capture: true });
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const grab = (event: MouseEvent) => {
      cancelFlight();
      if (event.button !== MIDDLE_BUTTON) return;
      // Windows would start auto-scrolling the editor under the pointer, and
      // the caret would move there.
      event.preventDefault();
      const pane = canvas.querySelector(".react-flow__pane");
      if (!pane || event.target === pane || !pane.contains(event.target as Node)) return;
      event.stopPropagation();
      pane.dispatchEvent(new MouseEvent(event.type, event));
    };
    canvas.addEventListener("mousedown", grab, { capture: true });
    return () => canvas.removeEventListener("mousedown", grab, { capture: true });
  }, [canvasRef]);

  return isHandActive;
}
