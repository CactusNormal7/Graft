import { useCallback } from "react";
import { useReactFlow } from "@xyflow/react";
import { useGraftStore } from "../store/useGraftStore";

/** React Flow measures the new block over the next frames. */
const BLOCK_SETTLE_MS = 60;
const FIT_OPTIONS = { duration: 300, maxZoom: 1.1, padding: 0.4 };

/** Open the whole schema as SQL in a new block, then frame that block. */
export function useOpenSchemaDump(): () => void {
  const { fitView } = useReactFlow();
  return useCallback(() => {
    const blockId = useGraftStore.getState().addSchemaDumpBlock();
    if (!blockId) return;
    useGraftStore.getState().setFocusedBlock(blockId);
    window.setTimeout(() => void fitView({ nodes: [{ id: blockId }], ...FIT_OPTIONS }), BLOCK_SETTLE_MS);
  }, [fitView]);
}
