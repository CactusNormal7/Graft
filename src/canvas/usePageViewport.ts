import { useLayoutEffect } from "react";
import { useStore } from "@xyflow/react";
import { useGraftStore } from "../store/useGraftStore";
import { useCanvasNavigation } from "./useCanvasNavigation";

/**
 * Each page keeps its own position and zoom: back on a page, or back from the
 * home screen, the view is where it was left. A page opened for the first
 * time is shown whole.
 */
export function usePageViewport() {
  const { currentViewport, jumpTo, pageViewport } = useCanvasNavigation();
  const isFlowReady = useStore((s) => s.panZoom !== null && s.width > 0);
  const projectPath = useGraftStore((s) => s.projectPath);
  const activePageId = useGraftStore((s) => s.activePageId);

  // Layout effect: the page must not be painted once with the previous page's view.
  useLayoutEffect(() => {
    if (!isFlowReady) return;
    jumpTo(useGraftStore.getState().pageViewports[activePageId] ?? pageViewport());
    return () => {
      const state = useGraftStore.getState();
      // Another project may reuse the same page ids.
      if (state.projectPath === projectPath) state.rememberPageViewport(activePageId, currentViewport());
    };
  }, [isFlowReady, projectPath, activePageId, currentViewport, jumpTo, pageViewport]);
}
