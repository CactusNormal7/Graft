import { useState } from "react";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { Play, Trash2 } from "lucide-react";
import { GROUP_COLORS } from "../../store/canvasModel";
import { useGraftStore, type GroupNode as GroupNodeType } from "../../store/useGraftStore";
import { useEditableTitle } from "./useEditableTitle";

const MIN_SIZE = { width: 220, height: 140 };
const FILL_OPACITY = 0.06;
const HEADER_OPACITY = 0.14;

/** Translucent version of a hex colour, for fills. */
function withAlpha(hexColor: string, alpha: number): string {
  const hex = hexColor.replace("#", "");
  const fullHex = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
  const value = parseInt(fullHex, 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

/**
 * A coloured zone behind blocks ("Migrations", "Debug"…). Blocks dropped inside
 * become its children and move with it; deleting it keeps the blocks.
 */
export function GroupNode({ id, data, selected }: NodeProps<GroupNodeType>) {
  const actions = useGraftStore.getState;
  const title = useEditableTitle(data.title, (next) => actions().renameGroup(id, next));
  const [isPaletteOpen, setPaletteOpen] = useState(false);
  const color = data.color;

  return (
    <div
      className={`group-zone${selected ? " is-selected" : ""}`}
      style={{ borderColor: withAlpha(color, 0.55), background: withAlpha(color, FILL_OPACITY) }}
    >
      <NodeResizer
        minWidth={MIN_SIZE.width}
        minHeight={MIN_SIZE.height}
        isVisible
        lineClassName="block-resize-line"
        handleClassName="block-resize-handle"
        onResizeEnd={(_event, size) => actions().resizeNode(id, size.width, size.height)}
      />

      <header className="group-zone__header" style={{ background: withAlpha(color, HEADER_OPACITY) }}>
        <button
          className="group-zone__swatch nodrag"
          style={{ background: color }}
          title="Change colour"
          onClick={() => setPaletteOpen((isOpen) => !isOpen)}
        />
        {title.isEditing ? (
          <input autoFocus className="block-title-input nodrag" {...title.inputProps} />
        ) : (
          <span className="group-zone__title" title="Double-click to rename" onDoubleClick={title.startEditing}>
            {data.title}
          </span>
        )}
        <button
          className="icon-button icon-button--sm nodrag group-zone__run"
          title="Run the blocks of this zone, in link order"
          onClick={() => void actions().runZone(id)}
        >
          <Play size={13} />
        </button>
        <button
          className="icon-button icon-button--sm nodrag group-zone__delete"
          title="Delete zone (keeps its blocks)"
          onClick={() => actions().deleteNodes([id])}
        >
          <Trash2 size={13} />
        </button>

        {isPaletteOpen && (
          <div className="group-zone__palette nodrag">
            {GROUP_COLORS.map((option) => (
              <button
                key={option}
                className={`group-zone__swatch${option === color ? " is-current" : ""}`}
                style={{ background: option }}
                title={option}
                onClick={() => {
                  actions().setGroupColor(id, option);
                  setPaletteOpen(false);
                }}
              />
            ))}
          </div>
        )}
      </header>
    </div>
  );
}
