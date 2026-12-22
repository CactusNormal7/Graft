/** Typing in a field or an editor, or pressing a focused button, is never a
 *  canvas shortcut; neither is anything outside the canvas, like a modal. */
export function isCanvasKeyTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest("input, textarea, select, button")) return false;
  return target === document.body || target.closest(".react-flow") !== null;
}
