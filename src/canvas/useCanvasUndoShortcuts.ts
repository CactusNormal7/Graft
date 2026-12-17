import { useEffect } from "react";
import { useGraftStore } from "../store/useGraftStore";
import { isCanvasKeyTarget } from "./canvasKeyTarget";

/**
 * Mod+Z / Shift+Mod+Z (and Ctrl+Y) undo and redo canvas edits while the
 * caret is not in an editor or a field, which keep their own undo.
 */
export function useCanvasUndoShortcuts() {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isCanvasKeyTarget(event.target) || event.altKey) return;
      const isModifierDown = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const isUndo = isModifierDown && key === "z" && !event.shiftKey;
      const isRedo = isModifierDown && ((key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey));
      if (!isUndo && !isRedo) return;
      event.preventDefault();
      const state = useGraftStore.getState();
      if (isUndo) state.undoCanvasChange();
      else state.redoCanvasChange();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
