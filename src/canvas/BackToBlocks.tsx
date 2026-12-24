import { useStore } from "@xyflow/react";
import { Crosshair } from "lucide-react";
import { shortcutLabel } from "../components/shortcuts";
import { isInView } from "../domain/canvasViewport";
import { nodeArea } from "../store/canvasModel";
import { useGraftStore } from "../store/useGraftStore";
import { landmarks, useCanvasNavigation } from "./useCanvasNavigation";

/** The way back when the view has drifted off to an empty part of the page. */
export function BackToBlocks() {
  const nodes = useGraftStore((s) => s.nodes);
  const tables = useGraftStore((s) => s.dbSchema);
  const { recentre } = useCanvasNavigation();
  const areas = landmarks(nodes).map((node) => nodeArea(node, nodes, tables));
  const isLost = useStore(({ transform: [x, y, zoom], width, height }) => {
    if (areas.length === 0) return false;
    return !areas.some((area) => isInView(area, { x, y, zoom }, { width, height }));
  });
  if (!isLost) return null;

  return (
    <div className="back-to-blocks" onMouseDown={(event) => event.preventDefault()}>
      <span>No block in view</span>
      <button className="button button--primary" onClick={recentre}>
        <Crosshair size={14} /> Back to blocks <kbd>{shortcutLabel("F")}</kbd>
      </button>
    </div>
  );
}
