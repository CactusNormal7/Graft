import { useState } from "react";
import { useStore } from "@xyflow/react";
import {
  Boxes,
  ChevronDown,
  Crosshair,
  Database,
  FileInput,
  House,
  Link2,
  Maximize,
  Minus,
  Play,
  Square,
  Plus,
  Save,
  Search,
  Server,
  Stethoscope,
  StickyNote,
  TriangleAlert,
} from "lucide-react";
import { useGraftStore } from "../store/useGraftStore";
import { ENGINE_LABEL, describeConnection, isServerConnection } from "../domain/connections";
import { BLOCK_TYPES, BLOCK_TYPE_LABEL } from "../canvas/nodes/blockChrome";
import { useNewBlockPosition } from "../canvas/useNewBlockPosition";
import { useCanvasNavigation } from "../canvas/useCanvasNavigation";
import { ContextMenu, type MenuAction } from "./ui/ContextMenu";
import { shortcutLabel } from "./shortcuts";
import { activeConnection } from "../store/projectSnapshot";

const ICON_SIZE = 15;

function DatabaseChip() {
  // The pill tells the state of the database the explorer shows.
  const connection = useGraftStore(activeConnection);
  const dbStatus = useGraftStore((s) => s.dbStatus);
  const openSettings = () => useGraftStore.getState().setProjectSettingsOpen(true);
  const isProblem = dbStatus === "missing" || dbStatus === "error";
  const label = describeConnection(connection);
  const EngineIcon = isServerConnection(connection) ? Server : Database;
  const tooltip =
    dbStatus === "missing"
      ? "Database file not found: click to relink it"
      : dbStatus === "error"
        ? "The database could not be reached: click to check the connection"
        : connection
          ? `${ENGINE_LABEL[connection.engine]} · ${connection.engine === "sqlite" ? connection.path : label}`
          : "Click to choose a database";
  return (
    <button className={`db-chip${isProblem ? " is-problem" : ""}`} title={tooltip} onClick={openSettings}>
      {isProblem ? <TriangleAlert size={13} /> : <EngineIcon size={13} />}
      <span className="db-chip__name">{label}</span>
      {!isProblem && dbStatus === "ok" && <span className="db-chip__dot" />}
    </button>
  );
}

/** Top bar of the canvas view: project, database, creation, run and zoom. */
export function Toolbar() {
  const projectName = useGraftStore((s) => s.projectName);
  const isDirty = useGraftStore((s) => s.isDirty);
  const isAutoSaveEnabled = useGraftStore((s) => s.isAutoSaveEnabled);
  const hasBlocks = useGraftStore((s) => s.nodes.some((node) => node.type === "sqlBlock"));
  const isRunningBatch = useGraftStore((s) => s.isRunningBatch);
  const showDependencyLinks = useGraftStore((s) => s.showDependencyLinks);
  const actions = useGraftStore.getState;

  const { fitPage, recentre, showNodes, zoomIn, zoomOut } = useCanvasNavigation();
  const isCanvasEmpty = useGraftStore((s) => s.nodes.length === 0);
  const viewportCentre = useNewBlockPosition();
  const zoom = useStore((s) => s.transform[2]);
  const [blockMenu, setBlockMenu] = useState<{ x: number; y: number } | null>(null);

  const blockMenuActions: MenuAction[] = [
    ...BLOCK_TYPES.map((blockType) => ({
      label: BLOCK_TYPE_LABEL[blockType],
      icon: <span className={`type-dot type-dot--${blockType}`} />,
      onClick: () => void actions().addBlock(blockType, viewportCentre()),
    })),
    { separator: true },
    {
      label: "Diagnostics zone",
      icon: <Stethoscope size={ICON_SIZE} />,
      hint: "Running queries, locks, sizes, unused indexes: ready-made checks for this engine",
      onClick: () => {
        const zoneId = actions().addDiagnosticsZone(viewportCentre());
        if (zoneId) showNodes([zoneId]);
      },
    },
  ];

  return (
    <header className="toolbar">
      <div className="toolbar__group">
        <button className="icon-button" title="Projects" onClick={actions().goHome}>
          <House size={ICON_SIZE} />
        </button>
        <button
          className="toolbar__project"
          title="Project settings"
          onClick={() => actions().setProjectSettingsOpen(true)}
        >
          {projectName}
          {isDirty && <span className="unsaved-dot" aria-label="Unsaved changes" />}
        </button>
        <DatabaseChip />
      </div>

      <div className="toolbar__group toolbar__group--center">
        <button
          className="button button--primary"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setBlockMenu({ x: rect.left, y: rect.bottom + 6 });
          }}
        >
          <Plus size={ICON_SIZE} /> Block <ChevronDown size={13} />
        </button>
        <button className="button" title="Add a coloured zone to group blocks" onClick={() => actions().addGroup(viewportCentre())}>
          <Boxes size={ICON_SIZE} /> <span className="toolbar__label">Zone</span>
        </button>
        <button className="button" title="Add a note to explain the blocks around it" onClick={() => actions().addNote(viewportCentre())}>
          <StickyNote size={ICON_SIZE} /> <span className="toolbar__label">Note</span>
        </button>
        {isRunningBatch ? (
          <button
            className="button button--danger"
            title="Cancel the running statement; the rest of the run is skipped"
            onClick={() => void actions().cancelRunningQuery()}
          >
            <Square size={ICON_SIZE} /> <span className="toolbar__label">Stop</span>
          </button>
        ) : (
          <button
            className="button"
            title="Run every block, following execution links; stops at the first error"
            disabled={!hasBlocks}
            onClick={() => void actions().runAll()}
          >
            <Play size={ICON_SIZE} /> <span className="toolbar__label">Run all</span>
          </button>
        )}
      </div>

      <div className="toolbar__group toolbar__group--end">
        <button
          className={`icon-button${showDependencyLinks ? " is-active" : ""}`}
          title={showDependencyLinks ? "Hide detected dependencies" : "Show detected dependencies"}
          onClick={actions().toggleDependencyLinks}
        >
          <Link2 size={ICON_SIZE} />
        </button>
        <button
          className="icon-button"
          title="Import a .sql file, a .csv into a table, or a nested .json as multi-table INSERTs"
          onClick={() => void actions().importDataFile()}
        >
          <FileInput size={ICON_SIZE} />
        </button>
        <button
          className="icon-button"
          title={`Search blocks, favorites and commands (${shortcutLabel("Mod+K")})`}
          onClick={() => actions().setPaletteOpen(true)}
        >
          <Search size={ICON_SIZE} />
        </button>
        <button
          className={`icon-button${isDirty ? " is-attention" : ""}`}
          title={`Save (${shortcutLabel("Mod+S")})${isAutoSaveEnabled ? ", auto-save is on" : ""}`}
          onClick={() => void actions().saveProject()}
        >
          <Save size={ICON_SIZE} />
        </button>

        <span className="toolbar__divider" />
        {/* Moving the view must not take the caret out of the editor being typed in. */}
        <div className="zoom-control" onMouseDown={(event) => event.preventDefault()}>
          <button className="icon-button icon-button--sm" title={`Zoom out (${shortcutLabel("Mod+-")})`} onClick={zoomOut}>
            <Minus size={13} />
          </button>
          <span className="zoom-control__value">{Math.round(zoom * 100)}%</span>
          <button className="icon-button icon-button--sm" title={`Zoom in (${shortcutLabel("Mod+=")})`} onClick={zoomIn}>
            <Plus size={13} />
          </button>
          <button
            className="icon-button icon-button--sm"
            title={`Fit to screen (${shortcutLabel("Mod+0")})`}
            disabled={isCanvasEmpty}
            onClick={fitPage}
          >
            <Maximize size={13} />
          </button>
          <button
            className="icon-button icon-button--sm"
            title={`Center the selected block (${shortcutLabel("F")})`}
            disabled={isCanvasEmpty}
            onClick={recentre}
          >
            <Crosshair size={13} />
          </button>
        </div>
      </div>

      {blockMenu && (
        <ContextMenu x={blockMenu.x} y={blockMenu.y} actions={blockMenuActions} onClose={() => setBlockMenu(null)} />
      )}
    </header>
  );
}
