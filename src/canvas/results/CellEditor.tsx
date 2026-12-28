import { useRef, useState } from "react";
import type { Cell } from "../../domain/resultShape";

/** Where editing goes on once a cell is done: the next cell, the previous
 *  one, or nowhere. */
export type EditorExit = "next" | "previous" | "stay";

interface CellEditorProps {
  /** The cell as shown; undefined in an added row that leaves it to the database. */
  value: Cell | undefined;
  /** Offers to leave the column to the database (added rows only). */
  canUseDefault: boolean;
  onSubmitText: (text: string, exit: EditorExit) => void;
  onSetNull: () => void;
  onUseDefault: () => void;
  onCancel: (exit: EditorExit) => void;
}

const MAX_VISIBLE_LINES = 6;

/** The field taking a cell's place while it is edited. Enter, Tab or leaving
 *  it keeps the text typed; Escape gives it up. NULL and the empty text are
 *  two different choices: an emptied field is the empty text, and says so. */
export function CellEditor({ value, canUseDefault, onSubmitText, onSetNull, onUseDefault, onCancel }: CellEditorProps) {
  const initialText = value === null || value === undefined ? "" : String(value);
  const [text, setText] = useState(initialText);
  const [isTouched, setTouched] = useState(false);

  // Closing removes the field, which may still fire its blur: only the first
  // way out counts.
  const isClosed = useRef(false);
  const closeWith = (close: () => void) => {
    if (isClosed.current) return;
    isClosed.current = true;
    close();
  };
  const leave = (exit: EditorExit) => closeWith(() => (isTouched ? onSubmitText(text, exit) : onCancel(exit)));
  const untouchedPlaceholder = value === null ? "NULL" : value === undefined ? "default" : "empty text";

  const handleKey = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const isNewLine = event.key === "Enter" && (event.shiftKey || event.altKey);
    if (event.key === "Enter" && !isNewLine) {
      event.preventDefault();
      leave("stay");
    }
    if (event.key === "Tab") {
      event.preventDefault();
      leave(event.shiftKey ? "previous" : "next");
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      closeWith(() => onCancel("stay"));
    }
  };

  return (
    <td className="result-table__editing">
      <div className="cell-editor nodrag">
        <textarea
          autoFocus
          className="cell-editor__input"
          rows={Math.min(text.split("\n").length, MAX_VISIBLE_LINES)}
          value={text}
          placeholder={isTouched ? "empty text" : untouchedPlaceholder}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setText(event.target.value);
            setTouched(true);
          }}
          onBlur={() => leave("stay")}
          onKeyDown={handleKey}
        />
        <EditorChoice label="NULL" title="No value (NULL)" onChoose={() => closeWith(onSetNull)} />
        <EditorChoice
          label="Empty"
          title="A text of zero characters, not NULL"
          onChoose={() => closeWith(() => onSubmitText("", "stay"))}
        />
        {canUseDefault && (
          <EditorChoice
            label="Default"
            title="Let the database fill this column"
            onChoose={() => closeWith(onUseDefault)}
          />
        )}
      </div>
    </td>
  );
}

function EditorChoice({ label, title, onChoose }: { label: string; title: string; onChoose: () => void }) {
  return (
    <button
      className="cell-editor__choice"
      title={title}
      tabIndex={-1}
      // Before the field loses focus, which would keep its text instead.
      onMouseDown={(event) => {
        event.preventDefault();
        onChoose();
      }}
    >
      {label}
    </button>
  );
}
