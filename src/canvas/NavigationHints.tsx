import { shortcutLabel } from "../components/shortcuts";
import { useGraftStore } from "../store/useGraftStore";

interface Hint {
  keys: string[];
  /** Another way to do the same, shown when there is room. */
  otherKey?: string;
  action: string;
  /** Only shown when the pages leave plenty of room (see shell.css). */
  isSecondary?: boolean;
}

const HINTS: Hint[] = [
  { keys: ["Scroll"], otherKey: "Space+Drag", action: "Move" },
  { keys: ["Mod+Scroll"], action: "Zoom" },
  { keys: ["F"], action: "Center" },
  { keys: ["Alt+↑", "Alt+↓"], action: "Previous / next block", isSecondary: true },
];

/** The gestures that move around the canvas, always in sight beside the pages. */
export function NavigationHints() {
  return (
    <div className="navigation-hints" aria-label="Canvas navigation">
      {HINTS.map(({ keys, otherKey, action, isSecondary }) => (
        <span key={action} className={`navigation-hints__item${isSecondary ? " is-secondary" : ""}`}>
          {keys.map((key) => (
            <kbd key={key}>{shortcutLabel(key)}</kbd>
          ))}
          {otherKey && <kbd className="navigation-hints__other-key">{shortcutLabel(otherKey)}</kbd>}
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
