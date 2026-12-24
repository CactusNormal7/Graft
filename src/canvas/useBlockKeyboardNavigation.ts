import { useEffect } from "react";
import { focusEditor } from "../components/editorRegistry";
import { adjacentSqlBlock, isSqlNode, type ReadingDirection } from "../store/canvasModel";
import { useGraftStore } from "../store/useGraftStore";
import { isCanvasKeyTarget, isNavigationKeyTarget } from "./canvasKeyTarget";
import { useCanvasNavigation } from "./useCanvasNavigation";

const DIRECTION_BY_KEY: Record<string, ReadingDirection> = { ArrowDown: "next", ArrowUp: "previous" };
const RECENTRE_KEY = "f";

function selectedBlockId(): string | null {
  const selected = useGraftStore.getState().nodes.filter((node) => node.selected && isSqlNode(node));
  return selected.length === 1 ? selected[0].id : null;
}

/**
 * Notebook-style keyboard moves on the canvas, once the caret has left the
 * editors (Escape in an editor selects its block): Alt+↓ / Alt+↑ go to the
 * next / previous block in reading order, F brings the selection back to the
 * centre, Enter puts the caret back in the selected block.
 */
export function useBlockKeyboardNavigation() {
  const { goToNode, recentre, showIfOutOfView } = useCanvasNavigation();

  useEffect(() => {
    const goToAdjacentBlock = (direction: ReadingDirection) => {
      const { nodes, focusedBlockId } = useGraftStore.getState();
      const target = adjacentSqlBlock(nodes, selectedBlockId() ?? focusedBlockId, direction);
      if (target) goToNode(target.id);
    };

    /** The move a key press asks for, or null when it asks for none. */
    const moveFor = (event: KeyboardEvent): (() => void) | null => {
      if (event.metaKey || event.ctrlKey) return null;
      const direction = DIRECTION_BY_KEY[event.key];
      if (event.altKey) {
        return direction && isNavigationKeyTarget(event.target) ? () => goToAdjacentBlock(direction) : null;
      }
      if (event.key.toLowerCase() === RECENTRE_KEY && !event.shiftKey) {
        return isNavigationKeyTarget(event.target) ? recentre : null;
      }
      const blockId = selectedBlockId();
      if (event.key !== "Enter" || !blockId || !isCanvasKeyTarget(event.target)) return null;
      return () => {
        focusEditor(blockId);
        showIfOutOfView(blockId);
      };
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const move = moveFor(event);
      if (!move) return;
      // Captured before React Flow, which would otherwise nudge the selected node.
      event.preventDefault();
      event.stopPropagation();
      move();
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [goToNode, recentre, showIfOutOfView]);
}
