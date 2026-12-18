import { useReactFlow } from "@xyflow/react";
import { FileCode2, FileInput, MousePointerClick, Network, Plus, Stethoscope } from "lucide-react";
import { useOpenSchemaDiagram } from "../components/useOpenSchemaDiagram";
import { useOpenSchemaDump } from "../components/useOpenSchemaDump";
import { useGraftStore } from "../store/useGraftStore";
import { BLOCK_TYPES, BLOCK_TYPE_LABEL } from "./nodes/blockChrome";

const ZONE_FIT_OPTIONS = { duration: 300, maxZoom: 1 };

/** First-run hints shown on an empty page: new blocks, and ways to start
 *  from the database itself once it has tables. */
export function EmptyCanvas() {
  const addBlock = useGraftStore((s) => s.addBlock);
  const hasConnection = useGraftStore((s) => s.connection !== null);
  const hasTables = useGraftStore((s) => s.dbSchema.length > 0);
  const { fitView, screenToFlowPosition } = useReactFlow();
  const openSchemaDiagram = useOpenSchemaDiagram();
  const openSchemaDump = useOpenSchemaDump();
  const actions = useGraftStore.getState;

  const viewportCentre = () => screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });

  const addAtCentre = (blockType: (typeof BLOCK_TYPES)[number]) => {
    const centre = viewportCentre();
    addBlock(blockType, { x: centre.x - 260, y: centre.y - 150 });
  };

  const addDiagnostics = () => {
    const zoneId = actions().addDiagnosticsZone(viewportCentre());
    if (zoneId) void fitView({ nodes: [{ id: zoneId }], ...ZONE_FIT_OPTIONS });
  };

  return (
    <div className="empty-canvas">
      <div className="empty-canvas__card">
        <div className="empty-canvas__icon">
          <MousePointerClick size={22} />
        </div>
        <h2 className="empty-canvas__title">An empty page</h2>
        <p className="empty-canvas__text">
          Double-click anywhere to add a query, or right-click for every block type. Drag from a block's edge to link it
          to the next step. Press <kbd>?</kbd> for the keyboard shortcuts.
        </p>
        <div className="empty-canvas__actions">
          {BLOCK_TYPES.slice(0, 3).map((blockType) => (
            <button key={blockType} className="button" onClick={() => addAtCentre(blockType)}>
              <Plus size={14} /> {BLOCK_TYPE_LABEL[blockType]}
            </button>
          ))}
        </div>
        {hasConnection && (
          <>
            <p className="empty-canvas__subtitle">Or start from the database</p>
            <div className="empty-canvas__actions">
              {hasTables && (
                <>
                  <button className="button button--ghost" onClick={openSchemaDiagram}>
                    <Network size={14} /> Schema diagram
                  </button>
                  <button className="button button--ghost" onClick={openSchemaDump}>
                    <FileCode2 size={14} /> Schema as SQL
                  </button>
                </>
              )}
              <button className="button button--ghost" onClick={addDiagnostics}>
                <Stethoscope size={14} /> Diagnostics
              </button>
              <button className="button button--ghost" onClick={() => void actions().importDataFile()}>
                <FileInput size={14} /> Import a file
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
