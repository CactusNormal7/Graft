import { useCallback, useState } from "react";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { FileCode2, FileDown, ListEnd, MoreHorizontal, RotateCw, X } from "lucide-react";
import { useGraftStore, type ResultNode } from "../../store/useGraftStore";
import { isInMultiSelection, isSqlNode } from "../../store/canvasModel";
import { ContextMenu, type MenuAction } from "../../components/ui/ContextMenu";
import { normalizeResultView, type ChartConfig } from "../../types";
import { ResultTable } from "../results/ResultTable";
import { usePlan } from "../results/usePlan";
import { useInnerScroll } from "../results/useInnerScroll";
import { PassiveAnchors } from "./BlockConnectors";
import { resultExportActions } from "./resultExportActions";
import { ResultFooter, ResultViewSwitcher, StatementResultSwitcher, StatusPill } from "./blockChrome";

const MIN_SIZE = { width: 320, height: 160 };
const MENU_ICON_SIZE = 14;

/** Read-only companion block showing the last result of its source SQL block. */
export function ResultBlockNode({ id, data, selected }: NodeProps<ResultNode>) {
  const actions = useGraftStore.getState;
  // The baseline is kept on the block that runs the query.
  const sourceBaseline = useGraftStore((s) => {
    const source = s.nodes.find((node) => node.id === data.sourceId);
    return source && isSqlNode(source) ? source.data.baseline : undefined;
  });
  const sourceDatabaseId = useGraftStore((s) => {
    const source = s.nodes.find((node) => node.id === data.sourceId);
    return source && isSqlNode(source) ? source.data.databaseId : undefined;
  });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const resultView = normalizeResultView(data.resultView);
  const hasPlan = usePlan(data.result, sourceDatabaseId) !== null;
  const resultScrollRef = useInnerScroll<HTMLDivElement>(selected === true);
  const hasRows = (data.result?.rows.length ?? 0) > 0;

  const handleChartConfig = useCallback(
    (config: ChartConfig) => actions().setChartConfig(id, config),
    [id, actions],
  );

  const menuActions: MenuAction[] = [
    {
      label: "Run source again",
      icon: <RotateCw size={MENU_ICON_SIZE} />,
      onClick: () => void actions().runBlock(data.sourceId),
    },
    { separator: true },
    ...resultExportActions(id, (data.result?.columns.length ?? 0) > 0),
    { separator: true },
    {
      label: "Generate INSERTs as a new block",
      icon: <FileCode2 size={MENU_ICON_SIZE} />,
      disabled: !hasRows,
      onClick: () => actions().generateInserts(id),
    },
    {
      label: "Copy INSERTs",
      icon: <ListEnd size={MENU_ICON_SIZE} />,
      disabled: !hasRows,
      onClick: () => void actions().copyInserts(id),
    },
    {
      label: "Export INSERTs (.sql)…",
      icon: <FileDown size={MENU_ICON_SIZE} />,
      disabled: !hasRows,
      onClick: () => void actions().exportInserts(id),
    },
    { separator: true },
    {
      label: "Close (result goes back inline)",
      icon: <X size={MENU_ICON_SIZE} />,
      danger: true,
      onClick: () => actions().deleteNodes([id]),
    },
  ];

  return (
    <div
      className={`block block--result${selected ? " is-selected" : ""} is-${data.status}`}
      onContextMenu={(event) => {
        // Left to the canvas, which offers to arrange the whole selection.
        if (isInMultiSelection(actions().nodes, id)) return;
        event.preventDefault();
        event.stopPropagation();
        setMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      <NodeResizer
        minWidth={MIN_SIZE.width}
        minHeight={MIN_SIZE.height}
        isVisible
        lineClassName="block-resize-line"
        handleClassName="block-resize-handle"
        onResizeEnd={(_event, size) => actions().resizeNode(id, size.width, size.height)}
      />
      <PassiveAnchors />

      <header className="block-header">
        <span className="type-badge type-badge--result">Result</span>
        <span className="block-title" title={`Result of “${data.sourceTitle}”`}>
          {data.sourceTitle}
        </span>
        <StatusPill status={data.status} />
        <div className="block-header__actions nodrag">
          {data.result && data.result.columns.length > 0 && (
            <>
              <StatementResultSwitcher
                result={data.result}
                onShow={(index) => actions().showStatementResult(id, index)}
              />
              <ResultViewSwitcher
                view={resultView}
                onChange={(view) => actions().setResultView(id, view)}
                hasPlan={hasPlan}
              />
            </>
          )}
          <button
            className="icon-button icon-button--sm"
            title="More actions"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      </header>

      {data.status === "error" && data.error && <pre className="block-error">{data.error}</pre>}

      {!data.result && data.status !== "error" && (
        <div className="block-placeholder text-muted">Run the source block to see its result here.</div>
      )}

      {data.result && (
        <>
          {data.result.columns.length > 0 && (
            <div className="block-result" ref={resultScrollRef}>
              <ResultTable
                result={data.result}
                view={resultView}
                chartConfig={data.chartConfig}
                onChartConfigChange={handleChartConfig}
                baseline={sourceBaseline}
                databaseId={sourceDatabaseId}
              />
            </div>
          )}
          <ResultFooter result={data.result} />
        </>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} actions={menuActions} onClose={() => setMenu(null)} />}
    </div>
  );
}
