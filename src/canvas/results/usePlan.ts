import { useMemo } from "react";
import { parsePlan, type PlanNode } from "../../domain/explainPlan";
import { dialectOfBlock } from "../../store/projectSnapshot";
import { useGraftStore } from "../../store/useGraftStore";
import type { QueryResult } from "../../types";

/** The query plan `result` holds, read in the dialect of `databaseId`, the
 *  database it came from (absent: the main one), or null. */
export function usePlan(result: QueryResult | null, databaseId: string | undefined): PlanNode | null {
  const dialect = useGraftStore((s) => dialectOfBlock(s, { databaseId }));
  return useMemo(() => (result ? parsePlan(result, dialect) : null), [result, dialect]);
}
