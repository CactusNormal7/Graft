import { TriangleAlert } from "lucide-react";
import { isFullScan, isMisestimated, type PlanNode } from "../../domain/explainPlan";

const TIME_FORMAT = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

/** A query plan as an indented tree. On PostgreSQL each step gets a bar
 *  sized by its share of the total time (measured plans) or of the total
 *  cost (estimated ones); full table scans and far-off estimates are flagged. */
export function PlanView({ plan }: { plan: PlanNode }) {
  const share = plan.actualTimeMs !== null ? timeShare(plan.actualTimeMs) : costShare(plan.estimatedCost);
  return (
    <ul className="plan-tree nodrag">
      <PlanStep node={plan} shareOf={share} />
    </ul>
  );
}

interface ShareOfTotal {
  of: (node: PlanNode) => number | null;
  describe: (share: number) => string;
}

function timeShare(totalMs: number): ShareOfTotal {
  return {
    of: (node) => (totalMs > 0 && node.actualTimeMs !== null ? node.actualTimeMs / totalMs : null),
    describe: (share) => `${Math.round(share * 100)}% of the total time`,
  };
}

function costShare(totalCost: number | null): ShareOfTotal {
  return {
    of: (node) => (totalCost && node.estimatedCost !== null ? node.estimatedCost / totalCost : null),
    describe: (share) => `${Math.round(share * 100)}% of the total cost`,
  };
}

function PlanStep({ node, shareOf }: { node: PlanNode; shareOf: ShareOfTotal }) {
  const share = shareOf.of(node);
  const isScan = isFullScan(node);
  const isOffEstimate = isMisestimated(node);
  return (
    <li className="plan-step">
      <div className={`plan-step__card${isScan ? " is-full-scan" : ""}`}>
        <div className="plan-step__header">
          {isScan && (
            <span title="Reads the whole table">
              <TriangleAlert size={12} className="plan-step__warning" />
            </span>
          )}
          <span className="plan-step__title">{node.title}</span>
          {node.estimatedRows !== null && (
            <span className="plan-step__metric">
              {node.actualRows !== null ? `est. ${node.estimatedRows}` : `${node.estimatedRows} rows`}
            </span>
          )}
          {node.actualRows !== null && (
            <span
              className={`plan-step__metric${isOffEstimate ? " is-misestimated" : ""}`}
              title={
                isOffEstimate
                  ? "Far from the estimate: the table's statistics may be stale (ANALYZE it) or a condition misleads the planner"
                  : undefined
              }
            >
              {node.actualRows} rows
            </span>
          )}
          {node.actualTimeMs !== null && (
            <span className="plan-step__metric">{TIME_FORMAT.format(node.actualTimeMs)} ms</span>
          )}
          {node.actualTimeMs === null && node.estimatedCost !== null && (
            <span className="plan-step__metric">cost {node.estimatedCost}</span>
          )}
        </div>
        {share !== null && (
          <div className="plan-step__cost" title={shareOf.describe(share)}>
            <div className="plan-step__cost-bar" style={{ width: `${Math.max(2, Math.min(1, share) * 100)}%` }} />
          </div>
        )}
        {node.details.map((detail) => (
          <div key={detail} className="plan-step__detail">
            {detail}
          </div>
        ))}
      </div>
      {node.children.length > 0 && (
        <ul className="plan-tree__children">
          {node.children.map((child, index) => (
            <PlanStep key={index} node={child} shareOf={shareOf} />
          ))}
        </ul>
      )}
    </li>
  );
}
