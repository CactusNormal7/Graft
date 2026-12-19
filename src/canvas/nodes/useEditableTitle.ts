import { useState } from "react";

/**
 * Inline rename for a block or group title: double-click to edit, Enter or
 * blur to save, Escape to cancel. Spread `inputProps` on the <input>.
 */
export function useEditableTitle(title: string, onRename: (next: string) => void) {
  const [isEditing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);

  const startEditing = () => {
    setDraft(title);
    setEditing(true);
  };

  const finish = (shouldSave: boolean) => {
    const next = draft.trim();
    if (shouldSave && next && next !== title) onRename(next);
    setEditing(false);
  };

  return {
    isEditing,
    startEditing,
    inputProps: {
      value: draft,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
      onBlur: () => finish(true),
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") finish(true);
        if (event.key === "Escape") finish(false);
      },
    },
  };
}
