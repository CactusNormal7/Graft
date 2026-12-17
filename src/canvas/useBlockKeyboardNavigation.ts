import { useEffect } from "react";
import { useReactFlow } from "@xyflow/react";
import { focusEditor } from "../components/editorRegistry";
import { adjacentSqlBlock, isSqlNode, type ReadingDirection } from "../store/canvasModel";
import { useGraftStore } from "../store/useGraftStore";

const DIRECTION_BY_KEY: Record<string, ReadingDirection> = { ArrowDown: "next", ArrowUp: "previous" };
const BLOCK_REVEAL = { duration: 250, maxZoom: 1.1, padding: 0.4 };

/** Typing in a field or an editor, or pressing a focused button, is never
 *  block navigation; neither is anything outside the canvas, like a modal. */
function isCanvasKeyTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest("input, textarea, select, button")) return false;
  return target === document.body || target.closest(".react-flow") !== null;
}

/**
 * Notebook-style keyboard moves on the canvas, once the caret has left the
 * editors (Escape in an editor selects its block): Alt+↓ / Alt+↑ select the
 * next / previous block in reading order and bring it into view, Enter puts
 * the caret back in the selected block.
 */
export function useBlockKeyboardNavigation() {
  const { fitView } = useReactFlow();

  useEffect(() => {
    const selectedBlockId = () => {
      const selected = useGraftStore.getState().nodes.filter((node) => node.selected && isSqlNode(node));
      return selected.length === 1 ? selected[0].id : null;
    };
    const currentBlockId = () => selectedBlockId() ?? useGraftStore.getState().focusedBlockId;

    const goToBlock = (direction: ReadingDirection) => {
      const state = useGraftStore.getState();
      const target = adjacentSqlBlock(state.nodes, currentBlockId(), direction);
      if (!target) return;
      state.selectOnlyBlock(target.id);
      void fitView({ nodes: [{ id: target.id }], ...BLOCK_REVEAL });
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isCanvasKeyTarget(event.target)) return;
      const direction = DIRECTION_BY_KEY[event.key];
      const isNavigation = direction !== undefined && event.altKey && !event.metaKey && !event.ctrlKey;
      const blockId = selectedBlockId();
      const isEdit = event.key === "Enter" && !event.altKey && blockId !== null;
      if (!isNavigation && !isEdit) return;
      // Captured before React Flow, which would otherwise nudge the selected node.
      event.preventDefault();
      event.stopPropagation();
      if (isNavigation) goToBlock(direction);
      else if (blockId) focusEditor(blockId);
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [fitView]);
}
