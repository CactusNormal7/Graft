import { useMemo } from "react";
import { parsePlan, type PlanNode } from "../../domain/explainPlan";
import { sqlDialectOf } from "../../store/projectSnapshot";
import { useGraftStore } from "../../store/useGraftStore";
import type { QueryResult } from "../../types";

/** The query plan `result` holds, read in the project's dialect, or null. */
export function usePlan(result: QueryResult | null): PlanNode | null {
  const dialect = useGraftStore(sqlDialectOf);
  return useMemo(() => (result ? parsePlan(result, dialect) : null), [result, dialect]);
}
