import type { Cell } from "../../domain/resultShape";

/** How a value reads in a tooltip or a menu; undefined: left to the database. */
export function valueLabel(value: Cell | undefined): string {
  if (value === undefined) return "default";
  if (value === null) return "NULL";
  return value === "" ? "empty text" : String(value);
}
