import { useReactFlow } from "@xyflow/react";
import { MousePointerClick, Plus } from "lucide-react";
import { useGraftStore } from "../store/useGraftStore";
import { BLOCK_TYPES, BLOCK_TYPE_LABEL } from "./nodes/blockChrome";

/** First-run hints shown on an empty page. */
export function EmptyCanvas() {
  const addBlock = useGraftStore((s) => s.addBlock);
  const { screenToFlowPosition } = useReactFlow();

  const addAtCentre = (blockType: (typeof BLOCK_TYPES)[number]) => {
    const centre = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    addBlock(blockType, { x: centre.x - 260, y: centre.y - 150 });
  };

  return (
    <div className="empty-canvas">
      <div className="empty-canvas__card">
        <div className="empty-canvas__icon">
          <MousePointerClick size={22} />
        </div>
        <h2 className="empty-canvas__title">An empty page</h2>
        <p className="empty-canvas__text">
          Double-click anywhere to add a query, or right-click for every block type. Drag from a block's
          edge to link it to the next step.
        </p>
        <div className="empty-canvas__actions">
          {BLOCK_TYPES.slice(0, 3).map((blockType) => (
            <button key={blockType} className="button" onClick={() => addAtCentre(blockType)}>
              <Plus size={14} /> {BLOCK_TYPE_LABEL[blockType]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
