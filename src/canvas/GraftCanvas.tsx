import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  useReactFlow,
  type EdgeChange,
  type FinalConnectionState,
  type OnBeforeDelete,
} from "@xyflow/react";
import {
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  ArrowLeftRight,
  Boxes,
  ClipboardPaste,
  Link2,
  Maximize,
  Merge,
  Pencil,
  StickyNote,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { useGraftStore, type AnyNode, type LinkEdge as LinkEdgeType } from "../store/useGraftStore";
import { isInMultiSelection, isSqlNode, isTableNode } from "../store/canvasModel";
import { ContextMenu, type MenuAction } from "../components/ui/ContextMenu";
import { SqlBlockNode } from "./nodes/SqlBlockNode";
import { ResultBlockNode } from "./nodes/ResultBlockNode";
import { GroupNode } from "./nodes/GroupNode";
import { NoteNode } from "./nodes/NoteNode";
import { TableNode } from "./nodes/TableNode";
import { BLOCK_TYPES, BLOCK_TYPE_LABEL } from "./nodes/blockChrome";
import { LinkEdge } from "./links/LinkEdge";
import { LinkMarkers } from "./links/LinkMarkers";
import { ConnectionPreview } from "./links/ConnectionPreview";
import { useDependencyLinks, useForeignKeyLinks } from "./links/useCanvasLinks";
import { EmptyCanvas } from "./EmptyCanvas";
import { shortcutLabel } from "../components/shortcuts";
import { ARRANGEMENT_LABEL, type Arrangement } from "../domain/nodeArrangement";
import { useBlockKeyboardNavigation } from "./useBlockKeyboardNavigation";
import { useCanvasEditShortcuts } from "./useCanvasEditShortcuts";
import { registerCanvasView } from "./canvasView";
import { useCanvasNavigation } from "./useCanvasNavigation";
import { useHandTool } from "./useHandTool";
import { usePageViewport } from "./usePageViewport";
import { usePinchGesture } from "./usePinchGesture";
import { useWheelRouting } from "./useWheelRouting";
import { BackToBlocks } from "./BackToBlocks";
import { MAX_ZOOM, MIN_ZOOM } from "../domain/canvasViewport";

/** Memoized: adding a block re-renders React Flow's list, not every block in it. */
const NODE_TYPES = {
  sqlBlock: memo(SqlBlockNode),
  resultBlock: memo(ResultBlockNode),
  group: memo(GroupNode),
  note: memo(NoteNode),
  table: memo(TableNode),
};
const EDGE_TYPES = { link: LinkEdge };
const DELETE_KEYS = ["Backspace", "Delete"];
const MENU_ICON_SIZE = 14;
const MINIMAP_SIZE = { width: 160, height: 110 };
/** The view follows the fingers on a trackpad: one pixel of wheel, one pixel of canvas. */
const PAN_SPEED = 1;
/** Distance within which a dragged link snaps to a block. */
const CONNECTION_SNAP_RADIUS = 40;
/** New block created by dropping a link on empty canvas: centred under the pointer. */
const DROPPED_BLOCK_OFFSET = { x: 40, y: 24 };

const ARRANGEMENT_ICON: Record<Arrangement, React.ReactNode> = {
  "align-left": <AlignStartVertical size={MENU_ICON_SIZE} />,
  "align-top": <AlignStartHorizontal size={MENU_ICON_SIZE} />,
  "distribute-horizontally": <AlignHorizontalSpaceAround size={MENU_ICON_SIZE} />,
  "distribute-vertically": <AlignVerticalSpaceAround size={MENU_ICON_SIZE} />,
};

type CanvasMenu = { x: number; y: number; actions: MenuAction[] };

/** The infinite canvas: blocks, zones and the links between them. */
export function GraftCanvas() {
  const nodes = useGraftStore((s) => s.nodes);
  const storedLinks = useGraftStore((s) => s.edges);
  const showDependencyLinks = useGraftStore((s) => s.showDependencyLinks);
  const actions = useGraftStore.getState;
  const { getIntersectingNodes, getInternalNode, screenToFlowPosition } = useReactFlow();
  const { centreOnPoint, fitPage, goToNode, newNodePosition, revealNodes } = useCanvasNavigation();
  const canvasRef = useRef<HTMLDivElement>(null);
  const isHandActive = useHandTool(canvasRef);
  useBlockKeyboardNavigation();
  useCanvasEditShortcuts();
  usePageViewport();
  usePinchGesture(canvasRef);
  useWheelRouting(canvasRef);
  useEffect(() => registerCanvasView({ newNodePosition, revealNodes }), [newNodePosition, revealNodes]);

  const dependencyLinks = useDependencyLinks(storedLinks, showDependencyLinks);
  const foreignKeyLinks = useForeignKeyLinks();
  // Derived links live outside the store, so their selection is kept here.
  const [selectedDerivedLinkId, setSelectedDerivedLinkId] = useState<string | null>(null);
  const [menu, setMenu] = useState<CanvasMenu | null>(null);

  const links = useMemo(
    () => [
      ...storedLinks,
      ...[...dependencyLinks, ...foreignKeyLinks].map((link) => ({
        ...link,
        selected: link.id === selectedDerivedLinkId,
      })),
    ],
    [storedLinks, dependencyLinks, foreignKeyLinks, selectedDerivedLinkId],
  );

  const handleLinkChanges = useCallback(
    (changes: EdgeChange<LinkEdgeType>[]) => {
      const isDerived = (id: string) => id.startsWith("dependency:") || id.startsWith("reference:");
      for (const change of changes) {
        if (change.type === "select" && isDerived(change.id)) {
          setSelectedDerivedLinkId(change.selected ? change.id : null);
        }
      }
      actions().onEdgesChange(changes.filter((change) => !("id" in change) || !isDerived(change.id)));
    },
    [actions],
  );

  // Node deletion goes through the store so cascades run (a block takes its
  // result block along, a zone releases its blocks).
  const handleBeforeDelete: OnBeforeDelete<AnyNode, LinkEdgeType> = useCallback(
    async ({ nodes: doomedNodes, edges: doomedLinks }) => {
      if (doomedNodes.length > 0) actions().deleteNodes(doomedNodes.map((node) => node.id));
      return { nodes: [], edges: doomedLinks.filter((link) => link.data?.kind === "flow") };
    },
    [actions],
  );

  const isValidConnection = useCallback(
    (connection: { source: string; target: string }) =>
      actions().checkConnection(connection.source, connection.target).isAllowed,
    [actions],
  );

  // Dropping a link on empty canvas creates the next block, already linked.
  // Dropping it on a block that refuses it explains why.
  const handleConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (state.isValid || !state.fromNode) return;
      if (state.toNode) {
        const check = actions().checkConnection(state.fromNode.id, state.toNode.id);
        if (!check.isAllowed) actions().notify("info", check.reason);
        return;
      }
      const pointer = "changedTouches" in event ? event.changedTouches[0] : event;
      const position = screenToFlowPosition({ x: pointer.clientX, y: pointer.clientY });
      const newBlockId = actions().addBlock("query", {
        x: position.x - DROPPED_BLOCK_OFFSET.x,
        y: position.y - DROPPED_BLOCK_OFFSET.y,
      });
      actions().connectBlocks({ source: state.fromNode.id, target: newBlockId, sourceHandle: null, targetHandle: null });
    },
    [actions, screenToFlowPosition],
  );

  // On drop, attach a block to the zone it overlaps (or detach it), converting
  // its position between absolute and zone-relative coordinates.
  const handleNodeDragStop = useCallback(
    (_event: React.MouseEvent | MouseEvent | TouchEvent, node: AnyNode) => {
      if (node.type === "group") return;
      const zoneId = getIntersectingNodes(node).find((candidate) => candidate.type === "group")?.id ?? null;
      if (zoneId === (node.parentId ?? null)) return;
      const absolute = getInternalNode(node.id)?.internals.positionAbsolute ?? node.position;
      const zoneOrigin = zoneId ? getInternalNode(zoneId)?.internals.positionAbsolute : null;
      const position = zoneOrigin
        ? { x: absolute.x - zoneOrigin.x, y: absolute.y - zoneOrigin.y }
        : { x: absolute.x, y: absolute.y };
      actions().reparentNode(node.id, zoneId, position);
    },
    [actions, getIntersectingNodes, getInternalNode],
  );

  const openSelectionMenu = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      const arrangements = Object.keys(ARRANGEMENT_LABEL) as Arrangement[];
      const selectedSqlBlockCount = actions().nodes.filter((node) => node.selected && isSqlNode(node)).length;
      setMenu({
        x: event.clientX,
        y: event.clientY,
        actions: [
          ...arrangements.map((arrangement) => ({
            label: ARRANGEMENT_LABEL[arrangement],
            icon: ARRANGEMENT_ICON[arrangement],
            onClick: () => actions().arrangeSelectedNodes(arrangement),
          })),
          { separator: true },
          {
            label: "Merge into one block",
            icon: <Merge size={MENU_ICON_SIZE} />,
            hint: "One script in run order; links to other blocks are kept",
            disabled: selectedSqlBlockCount < 2,
            onClick: () => actions().mergeSelectedBlocks(),
          },
        ],
      });
    },
    [actions],
  );

  // Stable, like every node handler: a new one re-renders all the blocks.
  const openNodeMenu = useCallback(
    (event: React.MouseEvent, node: AnyNode) => {
      if (isInMultiSelection(actions().nodes, node.id)) openSelectionMenu(event);
    },
    [actions, openSelectionMenu],
  );

  const openPaneMenu = (event: React.MouseEvent | MouseEvent) => {
    event.preventDefault();
    const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    setMenu({
      x: event.clientX,
      y: event.clientY,
      actions: [
        ...BLOCK_TYPES.map((blockType) => ({
          label: `New ${BLOCK_TYPE_LABEL[blockType].toLowerCase()}`,
          icon: <span className={`type-dot type-dot--${blockType}`} />,
          onClick: () => void actions().addBlock(blockType, position),
        })),
        { separator: true as const },
        { label: "New zone", icon: <Boxes size={MENU_ICON_SIZE} />, onClick: () => actions().addGroup(position) },
        { label: "New note", icon: <StickyNote size={MENU_ICON_SIZE} />, onClick: () => actions().addNote(position) },
        {
          label: "Paste here",
          icon: <ClipboardPaste size={MENU_ICON_SIZE} />,
          shortcut: shortcutLabel("Mod+V"),
          disabled: actions().canvasClipboard === null,
          hint: "Copy blocks, notes or zones first (select them, then Mod+C)",
          onClick: () => actions().pasteClipboard(position),
        },
        {
          label: "Show detected dependencies",
          icon: <Link2 size={MENU_ICON_SIZE} />,
          isChecked: actions().showDependencyLinks,
          onClick: () => actions().toggleDependencyLinks(),
        },
        { label: "Fit to screen", icon: <Maximize size={MENU_ICON_SIZE} />, onClick: fitPage },
      ],
    });
  };

  const openLinkMenu = (event: React.MouseEvent, link: LinkEdgeType) => {
    event.preventDefault();
    const kind = link.data?.kind;
    // A foreign key mirrors the database: nothing to do with it on the canvas.
    if (kind === "reference") return;
    const sourceNode = nodes.find((node) => node.id === link.source);
    const isFromTable = sourceNode !== undefined && isTableNode(sourceNode);
    const linkActions: MenuAction[] =
      kind === "flow"
        ? [
            {
              label: "Edit caption",
              icon: <Pencil size={MENU_ICON_SIZE} />,
              onClick: () => actions().setEditingLinkId(link.id),
            },
            {
              label: "Reverse direction",
              icon: <ArrowLeftRight size={MENU_ICON_SIZE} />,
              onClick: () => actions().reverseLink(link.id),
            },
            {
              label: "Run chain from here",
              icon: <Workflow size={MENU_ICON_SIZE} />,
              onClick: () => void actions().runChain(link.source),
            },
            { separator: true },
            {
              label: "Delete link",
              icon: <Trash2 size={MENU_ICON_SIZE} />,
              danger: true,
              onClick: () => actions().deleteLink(link.id),
            },
          ]
        : kind === "dependency"
          ? [
              ...(isFromTable
                ? []
                : [
                    {
                      label: "Turn into an execution link",
                      icon: <Workflow size={MENU_ICON_SIZE} />,
                      hint: "Run chain will then run the target after the source",
                      onClick: () =>
                        actions().connectBlocks({
                          source: link.source,
                          target: link.target,
                          sourceHandle: null,
                          targetHandle: null,
                        }),
                    },
                  ]),
              {
                label: "Hide detected dependencies",
                icon: <Link2 size={MENU_ICON_SIZE} />,
                onClick: () => actions().toggleDependencyLinks(),
              },
            ]
          : [
              {
                label: "Close the result block",
                icon: <X size={MENU_ICON_SIZE} />,
                onClick: () => actions().deleteNodes([link.target]),
              },
            ];
    setMenu({ x: event.clientX, y: event.clientY, actions: linkActions });
  };

  const addBlockAtPointer = (event: React.MouseEvent) => {
    const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    actions().addBlock("query", { x: position.x - DROPPED_BLOCK_OFFSET.x, y: position.y - DROPPED_BLOCK_OFFSET.y });
  };

  return (
    <div ref={canvasRef} className={`canvas${isHandActive ? " is-hand-active" : ""}`}>
      <LinkMarkers />
      <ReactFlow<AnyNode, LinkEdgeType>
        nodes={nodes}
        edges={links}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={actions().onNodesChange}
        onEdgesChange={handleLinkChanges}
        onConnect={actions().connectBlocks}
        onConnectEnd={handleConnectEnd}
        isValidConnection={isValidConnection}
        connectionLineComponent={ConnectionPreview}
        connectionRadius={CONNECTION_SNAP_RADIUS}
        onBeforeDelete={handleBeforeDelete}
        deleteKeyCode={DELETE_KEYS}
        onNodeDragStop={handleNodeDragStop}
        onPaneContextMenu={openPaneMenu}
        onSelectionContextMenu={openSelectionMenu}
        onNodeContextMenu={openNodeMenu}
        onEdgeContextMenu={openLinkMenu}
        onDoubleClick={(event) => {
          // Only a double-click on the empty background, not inside a block.
          if ((event.target as HTMLElement).classList.contains("react-flow__pane")) addBlockAtPointer(event);
        }}
        zoomOnDoubleClick={false}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        // Trackpad feel: two-finger scroll pans, pinch zooms.
        panOnScroll
        panOnScrollSpeed={PAN_SPEED}
        // `useHandTool` owns Space: it also pans from a block.
        panActivationKeyCode={null}
        zoomOnScroll={false}
        zoomOnPinch
        // Zones stay behind blocks even when selected.
        elevateNodesOnSelect={false}
        elevateEdgesOnSelect
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} className="canvas-background" />
        <MiniMap
          pannable
          zoomable
          className="canvas-minimap"
          nodeBorderRadius={8}
          nodeClassName={(node) => (node.selected ? "is-selected" : "")}
          style={MINIMAP_SIZE}
          onClick={(_event, point) => centreOnPoint(point)}
          onNodeClick={(event, node) => {
            event.stopPropagation();
            goToNode(node.id);
          }}
        />
      </ReactFlow>

      {nodes.length === 0 ? <EmptyCanvas /> : <BackToBlocks />}
      {menu && <ContextMenu x={menu.x} y={menu.y} actions={menu.actions} onClose={() => setMenu(null)} />}
    </div>
  );
}
