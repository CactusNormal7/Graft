/**
 * Query parameters written `:name` in a block, as in DataGrip or psql's
 * `:var`. Graft finds them (outside strings, quoted names, comments and
 * PostgreSQL dollar-quoted bodies, and never in a `::type` cast), the block
 * asks for their values, and the backend binds those values: they never
 * become part of the SQL text.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { splitStatements } from "./sqlStatements";

/** The SQL cut around its parameters: `fragments[0]`, `names[0]`, `fragments[1]`… */
export interface ParameterizedSql {
  fragments: string[];
  /** One entry per occurrence, so a name used twice appears twice. */
  names: string[];
}

/** A parameter's value; `null` is SQL `NULL`. */
export type ParameterValue = string | null;

/** What the backend's `execute_parameterized_sql` takes. */
export interface ParameterizedStatement {
  fragments: string[];
  values: ParameterValue[];
}

export type ParameterBinding =
  | { kind: "bound"; statement: ParameterizedStatement }
  | { kind: "missingValues"; names: string[] };

/** How a block's SQL goes to the backend. */
export type BlockRunPlan =
  | { kind: "script" }
  | { kind: "parameterized"; statement: ParameterizedStatement }
  | { kind: "refused"; reason: string };

/** A script runs as is; SQL with `:name` parameters runs as one bound statement. */
export function planBlockRun(sql: string, values: Readonly<Record<string, ParameterValue>> = {}): BlockRunPlan {
  const parameterized = findQueryParameters(sql);
  if (parameterized.names.length === 0) return { kind: "script" };
  if (splitStatements(sql).length > 1) {
    return {
      kind: "refused",
      reason: "Parameters (:name) work in a block with a single statement. Split the block, or run one statement.",
    };
  }
  const binding = bindQueryParameters(parameterized, values);
  if (binding.kind === "missingValues") {
    const names = binding.names.map((name) => `:${name}`).join(", ");
    return { kind: "refused", reason: `Give a value to ${names} before running.` };
  }
  return { kind: "parameterized", statement: binding.statement };
}

const QUOTE_CHARACTERS = new Set(["'", '"', "`"]);
const PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_]*/;
const DOLLAR_QUOTE_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;
/** A `:` right after one of these belongs to something else: `a::int`, `arr[1:n]`. */
const NOT_BEFORE_PARAMETER = /[A-Za-z0-9_:]/;

/** Cut `sql` around its `:name` parameters. */
export function findQueryParameters(sql: string): ParameterizedSql {
  const fragments: string[] = [];
  const names: string[] = [];
  let fragmentStart = 0;
  let index = 0;
  while (index < sql.length) {
    const skipTo = endOfSkippedText(sql, index);
    if (skipTo !== null) {
      index = skipTo;
      continue;
    }
    const name = parameterNameAt(sql, index);
    if (name === null) {
      index += 1;
      continue;
    }
    fragments.push(sql.slice(fragmentStart, index));
    names.push(name);
    index += 1 + name.length;
    fragmentStart = index;
  }
  fragments.push(sql.slice(fragmentStart));
  return { fragments, names };
}

/** The parameter names of `sql`, each once, in order of first use. */
export function queryParameterNames(sql: string): string[] {
  return [...new Set(findQueryParameters(sql).names)];
}

/** Pair each occurrence with its value; refuses when a parameter has none (an empty text counts as none, NULL does not). */
export function bindQueryParameters(
  parameterized: ParameterizedSql,
  values: Readonly<Record<string, ParameterValue>>,
): ParameterBinding {
  const missingNames = [...new Set(parameterized.names)].filter(
    (name) => values[name] === undefined || values[name] === "",
  );
  if (missingNames.length > 0) return { kind: "missingValues", names: missingNames };
  return {
    kind: "bound",
    statement: { fragments: parameterized.fragments, values: parameterized.names.map((name) => values[name]) },
  };
}

/** Where text that cannot hold a parameter ends, when one starts at `index`. */
function endOfSkippedText(sql: string, index: number): number | null {
  const character = sql[index];
  if (QUOTE_CHARACTERS.has(character)) return endAfter(sql, character, index + 1);
  if (sql.startsWith("--", index)) return endAfter(sql, "\n", index + 2);
  if (sql.startsWith("/*", index)) return endAfter(sql, "*/", index + 2);
  if (character === "$") {
    const tag = sql.slice(index).match(DOLLAR_QUOTE_TAG)?.[0];
    if (tag) return endAfter(sql, tag, index + tag.length);
  }
  return null;
}

/** Just past the next `closing` from `from`, or the end of the text. */
function endAfter(sql: string, closing: string, from: number): number {
  const closingIndex = sql.indexOf(closing, from);
  return closingIndex === -1 ? sql.length : closingIndex + closing.length;
}

function parameterNameAt(sql: string, index: number): string | null {
  if (sql[index] !== ":") return null;
  if (index > 0 && NOT_BEFORE_PARAMETER.test(sql[index - 1])) return null;
  return sql.slice(index + 1).match(PARAMETER_NAME)?.[0] ?? null;
}
