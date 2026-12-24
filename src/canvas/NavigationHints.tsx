import { shortcutLabel } from "../components/shortcuts";
import { useGraftStore } from "../store/useGraftStore";

const HINTS = [
  { keys: ["Scroll", "Space+Drag"], action: "Move" },
  { keys: ["Mod+Scroll"], action: "Zoom" },
  { keys: ["F"], action: "Center block" },
  { keys: ["Alt+↑", "Alt+↓"], action: "Previous / next block" },
];

/** The gestures that move around the canvas, always in sight beside the pages. */
export function NavigationHints() {
  return (
    <div className="navigation-hints" aria-label="Canvas navigation">
      {HINTS.map(({ keys, action }) => (
        <span key={action} className="navigation-hints__item">
          {keys.map((key) => (
            <kbd key={key}>{shortcutLabel(key)}</kbd>
          ))}
          {action}
        </span>
      ))}
      <button
        className="navigation-hints__all"
        title="Every shortcut"
        onClick={() => useGraftStore.getState().setShortcutsOpen(true)}
      >
        <kbd>?</kbd>
      </button>
    </div>
  );
}
