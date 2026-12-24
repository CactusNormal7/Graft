const TEXT_ENTRY = "input, textarea, select";
/** Dialogs, the palette and menus keep the keyboard while they are open. */
const OPEN_LAYER = '[aria-modal="true"], .palette-backdrop, .ctx-menu';

/** Typing in a field or an editor, or pressing a focused button, is never a
 *  canvas shortcut; neither is anything outside the canvas, like a modal. */
export function isCanvasKeyTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest(`${TEXT_ENTRY}, button`)) return false;
  return target === document.body || target.closest(".react-flow") !== null;
}

/** Keys that only move the view also work from a toolbar, sidebar or tab
 *  button just clicked, which mean nothing to it. */
export function isNavigationKeyTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest(TEXT_ENTRY)) return false;
  return document.querySelector(OPEN_LAYER) === null;
}
