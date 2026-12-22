import { useGraftStore } from "../store/useGraftStore";
import { SHORTCUT_GROUPS } from "./shortcutList";
import { shortcutLabel } from "./shortcuts";
import { Modal } from "./ui/Modal";

/** The keyboard shortcuts sheet (? on the canvas, Help menu, palette). */
export function ShortcutsModal() {
  const isOpen = useGraftStore((s) => s.isShortcutsOpen);
  if (!isOpen) return null;
  const close = () => useGraftStore.getState().setShortcutsOpen(false);

  return (
    <Modal title="Keyboard shortcuts" onClose={close} width="wide">
      <div className="shortcut-groups">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title} className="shortcut-group">
            <h3 className="shortcut-group__title">{group.title}</h3>
            {group.shortcuts.map((shortcut) => (
              <div key={shortcut.keys} className="shortcut-row">
                <span>{shortcut.action}</span>
                <kbd className="shortcut-row__keys">{shortcutLabel(shortcut.keys)}</kbd>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  );
}
