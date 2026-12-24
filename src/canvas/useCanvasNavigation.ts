import { useMemo } from "react";
import { flushSync } from "react-dom";
import { useReactFlow, useStoreApi } from "@xyflow/react";
import {
  boundsOf,
  canvasPointAtPaneCentre,
  isInView,
  isWhollyInView,
  nearestToPaneCentre,
  viewportCentredOn,
  viewportFitting,
  viewportNudgedTo,
  viewportReading,
  zoomStepFrom,
  zoomedAround,
  type Point,
  type Viewport,
  type ZoomDirection,
} from "../domain/canvasViewport";
import { isGroupNode, nodeArea, type AnyNode, type Size } from "../store/canvasModel";
import { useGraftStore } from "../store/useGraftStore";
import { endFlight, flightDestination, startFlight } from "./canvasFlight";

const MOVE_DURATION_MS = 250;
const ZOOM_DURATION_MS = 150;

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Blocks, notes and tables of a page; its zones when it has nothing else. */
export function landmarks(nodes: AnyNode[]): AnyNode[] {
  const contents = nodes.filter((node) => !isGroupNode(node));
  return contents.length > 0 ? contents : nodes;
}

/** What F and "Back to blocks" bring back: the selection, else the block last
 *  worked in, else the one closest to what is on screen. */
function nodesToCentre(nodes: AnyNode[], focusedBlockId: string | null): AnyNode[] {
  const selected = nodes.filter((node) => node.selected);
  return selected.length > 0 ? selected : nodes.filter((node) => node.id === focusedBlockId);
}

/**
 * Every move of the canvas made by a command rather than by a gesture. All of
 * them last the same time, and centre what they show, except `revealNodes`.
 */
export function useCanvasNavigation() {
  const { setViewport, getViewport } = useReactFlow();
  const flowStore = useStoreApi();

  return useMemo(() => {
    const state = useGraftStore.getState;
    const paneSize = () => {
      const { width, height } = flowStore.getState();
      return { width, height };
    };
    const areaOf = (node: AnyNode) => nodeArea(node, state().nodes, state().dbSchema);

    /** Where the view is, or is about to be. */
    const currentViewport = (): Viewport => flightDestination() ?? getViewport();

    const flyTo = (viewport: Viewport, durationMs: number) => {
      const flight = startFlight(viewport);
      // An interrupted move never settles: `cancelFlight` covers that case.
      void setViewport(viewport, { duration: prefersReducedMotion() ? 0 : durationMs }).then(() => endFlight(flight));
    };

    const jumpTo = (viewport: Viewport) => {
      endFlight(startFlight(viewport));
      void setViewport(viewport);
    };

    const showArea = (nodes: AnyNode[]) => {
      const bounds = boundsOf(nodes.map(areaOf));
      if (!bounds) return;
      const isOneBlock = nodes.length === 1 && !isGroupNode(nodes[0]);
      const viewport = isOneBlock
        ? viewportReading(bounds, paneSize(), currentViewport().zoom)
        : viewportFitting(bounds, paneSize());
      flyTo(viewport, MOVE_DURATION_MS);
    };

    const nodesOf = (ids: string[]) => state().nodes.filter((node) => ids.includes(node.id));

    const stepZoom = (direction: ZoomDirection) => {
      const { width, height } = paneSize();
      const viewport = currentViewport();
      const centre = { x: width / 2, y: height / 2 };
      flyTo(zoomedAround(viewport, centre, zoomStepFrom(viewport.zoom, direction)), ZOOM_DURATION_MS);
    };

    return {
      currentViewport,
      jumpTo,

      newNodePosition: (size: Size): Point => {
        const centre = canvasPointAtPaneCentre(currentViewport(), paneSize());
        return { x: centre.x - size.width / 2, y: centre.y - size.height / 2 };
      },

      /** A block the edge of the pane cuts is only pushed inside, to keep the
       *  surroundings in place; one that is elsewhere is brought to the centre. */
      revealNodes: (ids: string[]) => {
        const nodes = nodesOf(ids);
        const bounds = boundsOf(nodes.map(areaOf));
        const viewport = currentViewport();
        if (!bounds || isWhollyInView(bounds, viewport, paneSize())) return;
        const nudged = isInView(bounds, viewport, paneSize()) && viewportNudgedTo(bounds, viewport, paneSize());
        if (nudged) flyTo(nudged, MOVE_DURATION_MS);
        else showArea(nodes);
      },

      showIfOutOfView: (id: string) => {
        const node = state().nodes.find((candidate) => candidate.id === id);
        if (node && !isInView(areaOf(node), currentViewport(), paneSize())) showArea([node]);
      },

      /** The whole active page, as when it is first opened. */
      pageViewport: (): Viewport => {
        const bounds = boundsOf(state().nodes.map(areaOf));
        return bounds ? viewportFitting(bounds, paneSize()) : { x: 0, y: 0, zoom: 1 };
      },

      fitPage: () => showArea(state().nodes),

      zoomIn: () => stepZoom("in"),
      zoomOut: () => stepZoom("out"),

      centreOnPoint: (point: Point) =>
        flyTo(viewportCentredOn(point, paneSize(), currentViewport().zoom), MOVE_DURATION_MS),

      /** Select a node, on another page if need be, and bring it to the centre. */
      goToNode: (nodeId: string, pageId = state().activePageId) => {
        // The new page takes its own viewport when it renders: move after that.
        if (pageId !== state().activePageId) flushSync(() => state().switchPage(pageId));
        // Leave the editor or button the jump came from: keys now act on the target.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        state().selectOnlyBlock(nodeId);
        showArea(nodesOf([nodeId]));
      },

      recentre: () => {
        const { nodes, focusedBlockId } = state();
        const chosen = nodesToCentre(nodes, focusedBlockId);
        if (chosen.length > 0) return showArea(chosen);
        const areas = landmarks(nodes).map((node) => ({ node, ...areaOf(node) }));
        const nearest = nearestToPaneCentre(areas, currentViewport(), paneSize());
        if (nearest) showArea([nearest.node]);
      },
    };
  }, [flowStore, getViewport, setViewport]);
}
