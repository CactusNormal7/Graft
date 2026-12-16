import { useState } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useInternalNode,
  type EdgeProps,
} from "@xyflow/react";
import { ArrowLeftRight, Pencil, Trash2 } from "lucide-react";
import { useGraftStore, type LinkEdge as LinkEdgeType } from "../../store/useGraftStore";
import { floatingEnds, nodeRect } from "./floatingGeometry";
import { LINK_KIND_DESCRIPTION, arrowMarkerId } from "./linkStyle";

/** Wide invisible stroke so a thin link is easy to hover and click. */
const INTERACTION_WIDTH = 24;

function useIsRunningAlong(source: string, target: string): boolean {
  return useGraftStore((state) => {
    const statusOf = (id: string) => state.nodes.find((node) => node.id === id)?.data.status;
    return statusOf(source) === "running" && (statusOf(target) === "queued" || statusOf(target) === "running");
  });
}

/**
 * A link between two blocks. It floats: it leaves and enters each block on the
 * side facing the other one. Its look says what it means (see `linkStyle.ts`),
 * and a selected flow link offers rename / reverse / delete in place.
 */
export function LinkEdge({ id, source, target, data, selected }: EdgeProps<LinkEdgeType>) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  const isRunningAlong = useIsRunningAlong(source, target);
  const editingLinkId = useGraftStore((state) => state.editingLinkId);
  const setEditingLinkId = useGraftStore((state) => state.setEditingLinkId);
  const setLinkLabel = useGraftStore((state) => state.setLinkLabel);
  const reverseLink = useGraftStore((state) => state.reverseLink);
  const deleteLink = useGraftStore((state) => state.deleteLink);
  const [labelDraft, setLabelDraft] = useState("");

  if (!sourceNode || !targetNode || !data) return null;

  const kind = data.kind;
  const ends = floatingEnds(nodeRect(sourceNode), nodeRect(targetNode));
  const [path, labelX, labelY] = getBezierPath({ ...ends, curvature: 0.3 });
  const isHighlighted = selected === true || sourceNode.selected === true || targetNode.selected === true;
  const isEditing = editingLinkId === id;
  const hasLabel = Boolean(data.label);
  const showsToolbar = kind === "flow" && selected === true && !isEditing;
  const showsLabel = isEditing || showsToolbar || (hasLabel && kind !== "result");

  const startEditing = () => {
    setLabelDraft(data.label ?? "");
    setEditingLinkId(id);
  };
  const finishEditing = (shouldSave: boolean) => {
    if (shouldSave) setLinkLabel(id, labelDraft);
    setEditingLinkId(null);
  };

  const className = [
    "link-path",
    `link-path--${kind}`,
    isHighlighted ? "is-highlighted" : "",
    isRunningAlong ? "is-running" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className={className}
        markerEnd={`url(#${arrowMarkerId(kind, isHighlighted)})`}
        interactionWidth={INTERACTION_WIDTH}
      />
      {showsLabel && (
        <EdgeLabelRenderer>
          <div
            className={`link-label link-label--${kind}${isHighlighted ? " is-highlighted" : ""} nodrag nopan`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            title={LINK_KIND_DESCRIPTION[kind]}
            onDoubleClick={kind === "flow" ? startEditing : undefined}
          >
            {isEditing ? (
              <input
                autoFocus
                className="link-label__input"
                value={labelDraft}
                placeholder="Caption…"
                onChange={(event) => setLabelDraft(event.target.value)}
                onBlur={() => finishEditing(true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") finishEditing(true);
                  if (event.key === "Escape") finishEditing(false);
                }}
              />
            ) : (
              hasLabel && <span className="link-label__text">{data.label}</span>
            )}
            {showsToolbar && (
              <span className="link-label__actions">
                <button className="icon-button icon-button--xs" title="Edit caption" onClick={startEditing}>
                  <Pencil size={12} />
                </button>
                <button className="icon-button icon-button--xs" title="Reverse direction" onClick={() => reverseLink(id)}>
                  <ArrowLeftRight size={12} />
                </button>
                <button
                  className="icon-button icon-button--xs is-danger"
                  title="Delete link (Del)"
                  onClick={() => deleteLink(id)}
                >
                  <Trash2 size={12} />
                </button>
              </span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
