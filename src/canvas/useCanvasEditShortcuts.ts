import { useEffect } from "react";
import { useGraftStore, type GraftState } from "../store/useGraftStore";
import { isCanvasKeyTarget } from "./canvasKeyTarget";

type CanvasEdit = (state: GraftState) => void;

/** The canvas action of a key press (Mod+key, or ? for the shortcuts
 *  sheet), or null when it isn't one. */
function canvasEditFor(event: KeyboardEvent): CanvasEdit | null {
  if (event.key === "?" && !event.metaKey && !event.ctrlKey) return (state) => state.setShortcutsOpen(true);
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? (state) => state.redoCanvasChange() : (state) => state.undoCanvasChange();
  if (key === "y" && event.ctrlKey) return (state) => state.redoCanvasChange();
  if (event.shiftKey) return null;
  if (key === "c") return (state) => state.copySelection();
  if (key === "x") return (state) => state.cutSelection();
  if (key === "v") return (state) => state.pasteClipboard();
  return null;
}

/**
 * Undo / redo (Mod+Z, Shift+Mod+Z, Ctrl+Y), copy / cut / paste of nodes
 * (Mod+C, Mod+X, Mod+V) and the shortcuts sheet (?) while the caret is not in an editor or a field,
 * which keep their own. Selected text, as in a result table, copies as text.
 */
export function useCanvasEditShortcuts() {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isCanvasKeyTarget(event.target)) return;
      const edit = canvasEditFor(event);
      if (!edit) return;
      const hasTextSelection = (window.getSelection()?.toString() ?? "") !== "";
      if (hasTextSelection && ["c", "x"].includes(event.key.toLowerCase())) return;
      event.preventDefault();
      edit(useGraftStore.getState());
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
