/**
 * Query plans: the EXPLAIN statement for a block's SQL, and the plan the
 * engine answers turned into a tree the canvas can draw.
 *
 * PostgreSQL answers `EXPLAIN (FORMAT JSON)` with one JSON document (with
 * real row counts and timings under `ANALYZE`); SQLite
 * answers `EXPLAIN QUERY PLAN` with `id / parent / detail` rows. MySQL's plan
 * stays a table: its JSON format differs between MySQL and MariaDB.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { QueryResult } from "../types";
import type { DbEngine } from "./connections";
import { firstStatement, mayModifyDatabase } from "./sqlStatements";

export interface PlanNode {
  title: string;
  /** Conditions and keys worth reading: filter, index condition, sort key… */
  details: string[];
  estimatedRows: number | null;
  /** PostgreSQL's total cost estimate, in its arbitrary units. */
  estimatedCost: number | null;
  /** Rows really produced, over all loops (EXPLAIN ANALYZE only). */
  actualRows: number | null;
  /** Milliseconds really spent in this step and its children, over all
   *  loops (EXPLAIN ANALYZE only). */
  actualTimeMs: number | null;
  children: PlanNode[];
}

/** Engines whose plan Graft draws as a tree (MySQL's stays a table). */
export function canDrawPlan(dialect: DbEngine): boolean {
  return dialect !== "mysql";
}

/** The EXPLAIN statement for the first statement of `sql`. Only the first one
 *  is sent: with a whole script, the statements after it would really run.
 *  `isAnalyzed` (PostgreSQL) runs the statement to measure it: see
 *  `explainAnalyzeRefusal`. */
export function explainStatement(sql: string, dialect: DbEngine, isAnalyzed = false): string {
  const statement = firstStatement(sql);
  if (dialect === "postgres" && isAnalyzed) return `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`;
  if (dialect === "postgres") return `EXPLAIN (FORMAT JSON) ${statement}`;
  if (dialect === "sqlite") return `EXPLAIN QUERY PLAN ${statement}`;
  return `EXPLAIN ${statement}`;
}

/** Why EXPLAIN ANALYZE is not offered for `sql`, or null when it is. It
 *  really runs the statement, so it is kept to reads. */
export function explainAnalyzeRefusal(sql: string, dialect: DbEngine): string | null {
  if (dialect !== "postgres") return "Measured plans need PostgreSQL";
  if (mayModifyDatabase(firstStatement(sql))) return "It would really run this statement, which may change data";
  return null;
}

/** An estimate this far off the real row count, either way, points at stale
 *  statistics or a misleading condition. */
const MISESTIMATE_FACTOR = 10;

export function isMisestimated(node: PlanNode): boolean {
  if (node.estimatedRows === null || node.actualRows === null) return false;
  const larger = Math.max(node.estimatedRows, node.actualRows);
  const smaller = Math.max(1, Math.min(node.estimatedRows, node.actualRows));
  return larger / smaller >= MISESTIMATE_FACTOR;
}

export function parsePlan(result: QueryResult, dialect: DbEngine): PlanNode | null {
  if (dialect === "postgres") return parsePostgresPlan(result);
  if (dialect === "sqlite") return parseSqlitePlan(result);
  return null;
}

const SQLITE_PLAN_COLUMNS = ["id", "parent", "notused", "detail"];
/** PostgreSQL plan fields shown under a node, in this order. */
const POSTGRES_DETAIL_FIELDS = [
  "Index Cond",
  "Hash Cond",
  "Merge Cond",
  "Join Filter",
  "Filter",
  "Recheck Cond",
  "Sort Key",
  "Group Key",
];

interface PostgresPlanJson {
  [field: string]: unknown;
  Plans?: PostgresPlanJson[];
}

function parsePostgresPlan(result: QueryResult): PlanNode | null {
  if (result.columns.length !== 1 || result.columns[0] !== "QUERY PLAN" || result.rows.length !== 1) return null;
  const cell = result.rows[0][0];
  let document: unknown;
  try {
    document = typeof cell === "string" ? JSON.parse(cell) : cell;
  } catch {
    // Not the JSON format (e.g. a plain `EXPLAIN` typed by hand): show the table.
    return null;
  }
  const plan = Array.isArray(document) ? (document[0] as { Plan?: PostgresPlanJson })?.Plan : undefined;
  return plan ? postgresNode(plan) : null;
}

function numberField(plan: PostgresPlanJson, field: string): number | null {
  const value = plan[field];
  return typeof value === "number" ? value : null;
}

function postgresNode(plan: PostgresPlanJson): PlanNode {
  const relation = typeof plan["Relation Name"] === "string" ? ` on ${plan["Relation Name"]}` : "";
  const index = typeof plan["Index Name"] === "string" ? ` using ${plan["Index Name"]}` : "";
  // PostgreSQL reports actual rows and time per loop.
  const loops = numberField(plan, "Actual Loops") ?? 1;
  const actualRows = numberField(plan, "Actual Rows");
  const actualTime = numberField(plan, "Actual Total Time");
  return {
    actualRows: actualRows === null ? null : actualRows * loops,
    actualTimeMs: actualTime === null ? null : actualTime * loops,
    title: `${String(plan["Node Type"])}${relation}${index}`,
    details: POSTGRES_DETAIL_FIELDS.filter((field) => plan[field] !== undefined).map(
      (field) => `${field}: ${formatPlanValue(plan[field])}`,
    ),
    estimatedRows: typeof plan["Plan Rows"] === "number" ? plan["Plan Rows"] : null,
    estimatedCost: typeof plan["Total Cost"] === "number" ? plan["Total Cost"] : null,
    children: (plan.Plans ?? []).map(postgresNode),
  };
}

function formatPlanValue(value: unknown): string {
  return Array.isArray(value) ? value.join(", ") : String(value);
}

function parseSqlitePlan(result: QueryResult): PlanNode | null {
  if (result.columns.join(",") !== SQLITE_PLAN_COLUMNS.join(",")) return null;
  const root: PlanNode = {
    title: "Query plan",
    details: [],
    estimatedRows: null,
    estimatedCost: null,
    actualRows: null,
    actualTimeMs: null,
    children: [],
  };
  const nodesById = new Map<number, PlanNode>([[0, root]]);
  for (const [id, parent, , detail] of result.rows) {
    const node: PlanNode = {
      title: String(detail),
      details: [],
      estimatedRows: null,
      estimatedCost: null,
      actualRows: null,
      actualTimeMs: null,
      children: [],
    };
    nodesById.set(Number(id), node);
    (nodesById.get(Number(parent)) ?? root).children.push(node);
  }
  return root;
}

/** Full table scans: what a DBA looks for first in a plan. */
export function isFullScan(node: PlanNode): boolean {
  return /^Seq Scan\b/.test(node.title) || /^SCAN\b(?!.*\bUSING\b)/.test(node.title);
}
