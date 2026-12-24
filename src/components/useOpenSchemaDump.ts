import { useCallback } from "react";
import { useCanvasNavigation } from "../canvas/useCanvasNavigation";
import { useGraftStore } from "../store/useGraftStore";

/** Open the whole schema as SQL in a new block, then bring it to the centre. */
export function useOpenSchemaDump(): () => void {
  const { goToNode } = useCanvasNavigation();
  return useCallback(() => {
    const blockId = useGraftStore.getState().addSchemaDumpBlock();
    if (blockId) goToNode(blockId);
  }, [goToNode]);
}
