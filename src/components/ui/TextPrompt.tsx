import { useState } from "react";
import { Modal } from "./Modal";

interface TextPromptProps {
  title: string;
  label: string;
  initialValue: string;
  hint?: string;
  submitLabel: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

/** A one-field dialog, replacing the browser's blocking `window.prompt`. */
export function TextPrompt({ title, label, initialValue, hint, submitLabel, onSubmit, onCancel }: TextPromptProps) {
  const [value, setValue] = useState(initialValue);
  const canSubmit = value.trim().length > 0;
  const submit = () => {
    if (canSubmit) onSubmit(value.trim());
  };

  return (
    <Modal
      title={title}
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button button--primary" disabled={!canSubmit} onClick={submit}>
            {submitLabel}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">{label}</span>
        <input
          autoFocus
          className="input"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && submit()}
        />
        {hint && <span className="field__hint">{hint}</span>}
      </label>
    </Modal>
  );
}
