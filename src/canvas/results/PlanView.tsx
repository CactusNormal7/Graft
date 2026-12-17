import { TriangleAlert } from "lucide-react";
import { isFullScan, type PlanNode } from "../../domain/explainPlan";

/** A query plan as an indented tree. On PostgreSQL each step gets a bar
 *  sized by its share of the total cost; full table scans are flagged. */
export function PlanView({ plan }: { plan: PlanNode }) {
  return (
    <ul className="plan-tree nodrag">
      <PlanStep node={plan} totalCost={plan.estimatedCost} />
    </ul>
  );
}

function PlanStep({ node, totalCost }: { node: PlanNode; totalCost: number | null }) {
  const costShare = totalCost && node.estimatedCost !== null ? node.estimatedCost / totalCost : null;
  const isScan = isFullScan(node);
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
          {node.estimatedRows !== null && <span className="plan-step__metric">{node.estimatedRows} rows</span>}
          {node.estimatedCost !== null && <span className="plan-step__metric">cost {node.estimatedCost}</span>}
        </div>
        {costShare !== null && (
          <div className="plan-step__cost" title={`${Math.round(costShare * 100)}% of the total cost`}>
            <div className="plan-step__cost-bar" style={{ width: `${Math.max(2, costShare * 100)}%` }} />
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
            <PlanStep key={index} node={child} totalCost={totalCost} />
          ))}
        </ul>
      )}
    </li>
  );
}
