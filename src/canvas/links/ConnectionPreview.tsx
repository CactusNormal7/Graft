import { getBezierPath, type ConnectionLineComponentProps } from "@xyflow/react";

/**
 * The link being drawn while dragging from a block connector. It turns green
 * over a block that accepts it and red over one that doesn't.
 */
export function ConnectionPreview({
  fromX,
  fromY,
  fromPosition,
  toX,
  toY,
  toPosition,
  connectionStatus,
}: ConnectionLineComponentProps) {
  const [path] = getBezierPath({
    sourceX: fromX,
    sourceY: fromY,
    sourcePosition: fromPosition,
    targetX: toX,
    targetY: toY,
    targetPosition: toPosition,
  });
  const statusClass = connectionStatus ? ` is-${connectionStatus}` : "";
  return (
    <g className={`connection-preview${statusClass}`}>
      <path d={path} className="connection-preview__path" />
      <circle cx={toX} cy={toY} r={4} className="connection-preview__tip" />
    </g>
  );
}
