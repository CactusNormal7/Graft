import { Check, Clock, Columns3, Minus, TriangleAlert } from "lucide-react";
import { describeSource, isGrantablePrivilege, type AccessIndex } from "../../domain/access";
import { cellState, type AccessDraft, type CellState, type PrivilegeCell } from "../../domain/accessDraft";

const ICON_SIZE = 13;
/** Past this, filtering finds a row faster than scrolling. */
const MAX_ROWS = 200;

/** A line of the matrix: one role on one table. */
export interface MatrixRow {
  roleId: string;
  table: string;
  label: string;
  /** Why none of the row's rights work as they are. */
  warning?: string;
}

interface PrivilegeMatrixProps {
  index: AccessIndex;
  draft: AccessDraft;
  /** What a row stands for: "Table" or "Role". */
  rowTitle: string;
  rows: MatrixRow[];
  privileges: string[];
  onToggle: (cell: PrivilegeCell) => void;
  onToggleColumn: (cells: PrivilegeCell[]) => void;
}

/** Who may do what, one privilege per column. Clicking only drafts a change. */
export function PrivilegeMatrix({ index, draft, rowTitle, rows, privileges, onToggle, onToggleColumn }: PrivilegeMatrixProps) {
  const shownRows = rows.slice(0, MAX_ROWS);
  const hiddenCount = rows.length - shownRows.length;
  const columnCells = (privilege: string) => shownRows.map(({ roleId, table }) => ({ roleId, table, privilege }));

  return (
    <div className="access-matrix">
      <table>
        <thead>
          <tr>
            <th className="access-matrix__label">{rowTitle}</th>
            {privileges.map((privilege) => (
              <th key={privilege}>
                <button
                  className="access-matrix__column"
                  title={columnHint(privilege, index)}
                  disabled={!isGrantablePrivilege(privilege, index.access.server) || shownRows.length === 0}
                  onClick={() => onToggleColumn(columnCells(privilege))}
                >
                  {privilege.toLowerCase()}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shownRows.map((row) => (
            <tr key={JSON.stringify([row.roleId, row.table])}>
              <th className="access-matrix__label" scope="row">
                <span title={row.label}>{row.label}</span>
                {row.warning && (
                  <span className="access-matrix__warning" title={row.warning}>
                    <TriangleAlert size={12} />
                  </span>
                )}
              </th>
              {privileges.map((privilege) => {
                const cell = { roleId: row.roleId, table: row.table, privilege };
                return (
                  <td key={privilege}>
                    <CellButton
                      state={cellState(index, draft, cell)}
                      index={index}
                      name={`${privilege} · ${row.label}`}
                      onClick={() => onToggle(cell)}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="access-panel__empty">Nothing to show.</p>}
      {hiddenCount > 0 && <p className="access-panel__empty">{hiddenCount} more, not shown: filter to find them. A column header only changes the rows shown.</p>}
    </div>
  );
}

function columnHint(privilege: string, index: AccessIndex): string {
  if (!isGrantablePrivilege(privilege, index.access.server)) {
    return "Dropping a table can't be granted on PostgreSQL: it comes with owning the table or its schema";
  }
  const hint = "Give it on every row shown, or take it back when they all have it";
  const isFiltering = privilege === "UPDATE" || privilege === "DELETE";
  return isFiltering ? `${hint}. Needs select too, to choose rows with a WHERE` : hint;
}

const NEXT_HINT: Record<NonNullable<CellState["next"]>, string> = {
  grant: "Click to grant it on the whole table",
  revoke: "Click to take it back",
  undo: "Click to undo this change",
};

function cellTitle(name: string, state: CellState, index: AccessIndex): string {
  const { change, level, next, sources } = state;
  const reasons = sources.map((source) => describeSource(index, source));
  const pending = change ? [change.isGranted ? "Will be granted" : "Will be taken back"] : [];
  const isKept = change !== null && !change.isGranted && level !== "none";
  const held = reasons.length > 0 ? reasons.map((reason) => `${isKept ? "Still there " : ""}${reason}`) : ["Not granted"];
  const isInheritedOnly = next === null && sources.length > 0;
  const action = next ? [NEXT_HINT[next]] : isInheritedOnly ? ["Change it where it comes from"] : [];
  return [name, ...pending, ...(change?.isGranted ? [] : held), ...action].join("\n");
}

const LEVEL_ICON = {
  full: <Check size={ICON_SIZE} />,
  columns: <Columns3 size={ICON_SIZE} />,
  onDemand: <Clock size={ICON_SIZE} />,
  none: <Minus size={ICON_SIZE} />,
};
const LEVEL_LABEL = { full: "yes", columns: "some columns", onDemand: "after SET ROLE", none: "no" };

interface CellButtonProps {
  state: CellState;
  index: AccessIndex;
  name: string;
  onClick: () => void;
}

function CellButton({ state, index, name, onClick }: CellButtonProps) {
  const classes = [
    "access-cell",
    `access-cell--${state.level}`,
    state.isDirect ? "is-direct" : "",
    state.change ? (state.change.isGranted ? "is-added" : "is-removed") : "",
  ];
  return (
    // aria-disabled instead of `disabled`, which would hide the tooltip saying why.
    <button
      className={classes.filter(Boolean).join(" ")}
      aria-disabled={state.next === null || undefined}
      aria-label={`${name}: ${LEVEL_LABEL[state.level]}`}
      title={cellTitle(name, state, index)}
      onClick={onClick}
    >
      {LEVEL_ICON[state.level]}
    </button>
  );
}
