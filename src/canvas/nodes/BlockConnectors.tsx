import { Handle, Position, useConnection } from "@xyflow/react";

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

/**
 * Link handles of a SQL block.
 *
 * - One connector knob per side (visible on hover): drag from any of them to
 *   draw an execution link. Links float, so the side only matters for comfort.
 * - While another block's link is being drawn, the whole block becomes a drop
 *   zone: no need to aim at a tiny handle.
 * - A hidden target handle stays mounted so stored links always have an anchor.
 */
export function BlockConnectors({ blockId }: { blockId: string }) {
  const connection = useConnection();
  const isLinkComingFromElsewhere = connection.inProgress && connection.fromNode.id !== blockId;
  const isHoveredTarget = isLinkComingFromElsewhere && connection.toNode?.id === blockId;

  return (
    <>
      {SIDES.map((side) => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={side}
          className="block-connector"
          isConnectableEnd={false}
          title="Drag to link: the target will run after this block"
        />
      ))}
      <Handle type="target" position={Position.Left} className="hidden-anchor" isConnectableStart={false} />
      {isLinkComingFromElsewhere && (
        <Handle
          id="drop-zone"
          type="target"
          position={Position.Top}
          className={`block-drop-zone${isHoveredTarget ? ` is-${connection.isValid ? "valid" : "invalid"}` : ""}`}
          isConnectableStart={false}
        />
      )}
    </>
  );
}

/** Invisible anchors for blocks that are linked but never drawn from. */
export function PassiveAnchors() {
  return (
    <>
      <Handle type="target" position={Position.Left} className="hidden-anchor" isConnectable={false} />
      <Handle type="source" position={Position.Right} className="hidden-anchor" isConnectable={false} />
    </>
  );
}
