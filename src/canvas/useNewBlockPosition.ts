import { useCallback } from "react";
import { useReactFlow } from "@xyflow/react";

/** Half a block, so a new block lands centred on the screen. */
const NEW_BLOCK_OFFSET = { x: 260, y: 150 };

/** Canvas position for a block created from a toolbar or menu command:
 *  the middle of what the user is looking at. */
export function useNewBlockPosition() {
  const { screenToFlowPosition } = useReactFlow();
  return useCallback(() => {
    const centre = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    return { x: centre.x - NEW_BLOCK_OFFSET.x, y: centre.y - NEW_BLOCK_OFFSET.y };
  }, [screenToFlowPosition]);
}
