import { NodeResizer, type NodeProps } from "@xyflow/react";
import { StickyNote, Trash2 } from "lucide-react";
import { useGraftStore, type NoteNode as NoteNodeType } from "../../store/useGraftStore";

const MIN_SIZE = { width: 180, height: 100 };

/** Free text beside the blocks: why a migration exists, what to check next.
 *  Dragged by its header; the text is edited in place. */
export function NoteNode({ id, data, selected }: NodeProps<NoteNodeType>) {
  const actions = useGraftStore.getState;

  return (
    <div className={`note${selected ? " is-selected" : ""}`}>
      <NodeResizer
        minWidth={MIN_SIZE.width}
        minHeight={MIN_SIZE.height}
        isVisible={selected}
        lineClassName="block-resize-line"
        handleClassName="block-resize-handle"
        onResizeEnd={(_event, size) => actions().resizeNode(id, size.width, size.height)}
      />
      <header className="note__header">
        <StickyNote size={12} />
        <span>Note</span>
        <button
          className="icon-button icon-button--xs nodrag note__delete"
          title="Delete note"
          onClick={() => actions().deleteNodes([id])}
        >
          <Trash2 size={11} />
        </button>
      </header>
      <textarea
        className="note__text nodrag nowheel"
        value={data.text}
        placeholder="Write a note…"
        spellCheck
        onChange={(event) => actions().updateNoteText(id, event.target.value)}
      />
    </div>
  );
}
