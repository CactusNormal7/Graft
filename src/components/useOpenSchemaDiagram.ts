import { useCallback } from "react";
import { useReactFlow } from "@xyflow/react";
import { useGraftStore } from "../store/useGraftStore";

/** React Flow measures the new page's nodes over the next frames. */
const PAGE_SETTLE_MS = 60;
const FIT_OPTIONS = { duration: 300, padding: 0.1, maxZoom: 1 };

/** Open the schema diagram page, then frame the whole diagram. */
export function useOpenSchemaDiagram(): () => void {
  const { fitView } = useReactFlow();
  return useCallback(() => {
    const pageCountBefore = useGraftStore.getState().pages.length;
    useGraftStore.getState().openSchemaDiagram();
    if (useGraftStore.getState().pages.length === pageCountBefore) return;
    window.setTimeout(() => void fitView(FIT_OPTIONS), PAGE_SETTLE_MS);
  }, [fitView]);
}
