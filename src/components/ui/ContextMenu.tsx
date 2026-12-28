import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";

export type MenuAction =
  | {
      label: string;
      icon?: ReactNode;
      /** Shows a check mark: the option is currently on. */
      isChecked?: boolean;
      onClick?: () => void;
      shortcut?: string;
      disabled?: boolean;
      /** Tooltip — typically why the item is disabled. */
      hint?: string;
      danger?: boolean;
      separator?: false;
    }
  | { separator: true; label?: never; onClick?: never; icon?: never; isChecked?: never };

interface Props {
  x: number;
  y: number;
  actions: MenuAction[];
  onClose: () => void;
}

/**
 * Small custom menu (right-click or "more" button), portaled to <body> so it
 * isn't clipped by a block's `overflow: hidden`. Positions itself at (x, y), then adjusts to stay
 * inside the viewport. Closes on outside click, Escape, or after an action.
 */
export function ContextMenu({ x, y, actions, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { innerWidth: vw, innerHeight: vh } = window;
    // Its layout size: the opening animation shrinks what is measured on screen.
    const nx = Math.min(x, vw - el.offsetWidth - 8);
    const ny = Math.min(y, vh - el.offsetHeight - 8);
    setPos({ x: Math.max(4, nx), y: Math.max(4, ny) });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // `mousedown` on capture so we close before React Flow processes drag.
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className="ctx-menu"
      style={{ left: pos.x, top: pos.y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {actions.map((action, index) => {
        if (action.separator) return <div key={index} className="ctx-menu__sep" />;
        return (
          // aria-disabled instead of `disabled`: a disabled <button> swallows
          // hover, so its tooltip (the reason it's unavailable) never shows.
          <button
            key={index}
            className={`ctx-menu__item${action.danger ? " is-danger" : ""}`}
            aria-disabled={action.disabled || undefined}
            title={action.hint}
            onClick={() => {
              if (action.disabled) return;
              action.onClick?.();
              onClose();
            }}
          >
            <span className="ctx-menu__icon">{action.isChecked ? <Check size={13} /> : action.icon}</span>
            <span className="ctx-menu__label">{action.label}</span>
            {action.shortcut && <span className="ctx-menu__shortcut">{action.shortcut}</span>}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
