import { useEffect, type RefObject } from "react";
import { zoomedAround } from "../domain/canvasViewport";
import { useCanvasNavigation } from "./useCanvasNavigation";

/** WebKit's own trackpad event; not part of the DOM typings. */
interface WebKitGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

/**
 * Trackpad pinch on macOS. Chromium reports a pinch as Ctrl + wheel, which
 * React Flow handles; WebKit, the macOS webview, sends gesture events instead.
 */
export function usePinchGesture(canvasRef: RefObject<HTMLElement | null>) {
  const { currentViewport, jumpTo } = useCanvasNavigation();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let lastScale = 1;

    const startPinch = (event: Event) => {
      event.preventDefault();
      lastScale = 1;
    };
    const pinch = (event: Event) => {
      event.preventDefault();
      const { scale, clientX, clientY } = event as WebKitGestureEvent;
      const { left, top } = canvas.getBoundingClientRect();
      const viewport = currentViewport();
      jumpTo(zoomedAround(viewport, { x: clientX - left, y: clientY - top }, viewport.zoom * (scale / lastScale)));
      lastScale = scale;
    };

    canvas.addEventListener("gesturestart", startPinch);
    canvas.addEventListener("gesturechange", pinch);
    return () => {
      canvas.removeEventListener("gesturestart", startPinch);
      canvas.removeEventListener("gesturechange", pinch);
    };
  }, [canvasRef, currentViewport, jumpTo]);
}
