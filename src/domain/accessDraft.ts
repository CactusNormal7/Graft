/**
 * Changes prepared in the access window, before their SQL is written: which
 * privileges to give or take back, and what the matrix shows meanwhile.
 *
 * Pure module: no React, no store, no Tauri.
 */
import {
  canCurrentRoleGrant,
  directGrants,
  indexAccess,
  isGrantablePrivilege,
  passedOnTo,
  privilegeLevel,
  privilegeSources,
  roleNames,
  type AccessIndex,
  type PrivilegeLevel,
  type PrivilegeSource,
} from "./access";
import type { PrivilegeChange } from "./accessSql";

export type AccessDraft = ReadonlyMap<string, PrivilegeChange>;

export const EMPTY_DRAFT: AccessDraft = new Map();

/** One privilege of one role on one table. */
export interface PrivilegeCell {
  roleId: string;
  table: string;
  privilege: string;
}

const keyOf = ({ roleId, table, privilege }: PrivilegeCell) => JSON.stringify([roleId, table, privilege]);

export interface CellState {
  /** With the drafted change made. */
  level: PrivilegeLevel;
  /** Granted to the role itself, on this table: it can be taken back here. */
  isDirect: boolean;
  change: PrivilegeChange | null;
  sources: PrivilegeSource[];
  /** What clicking would draft: null when nothing can be changed here. */
  next: "grant" | "revoke" | "undo" | null;
}

const isOwnGrant = (source: PrivilegeSource) =>
  source.via.length === 0 && (source.kind === "grant" || source.kind === "owner");

export function cellState(index: AccessIndex, draft: AccessDraft, cell: PrivilegeCell): CellState {
  const { roleId, table, privilege } = cell;
  const change = draft.get(keyOf(cell)) ?? null;
  const direct = directGrants(index, roleId, table, privilege);
  const isOnTable = direct.some((grant) => !grant.columns);
  const allSources = privilegeSources(index, roleId, table, privilege);
  const otherSources = allSources.filter((source) => !isOwnGrant(source));

  if (!change) {
    const level = privilegeLevel(allSources);
    const isChangeable = isGrantablePrivilege(privilege, index.access.server);
    const canGrant = isChangeable && level !== "full";
    return {
      level,
      isDirect: direct.length > 0,
      change,
      sources: allSources,
      next: isOnTable ? "revoke" : canGrant ? "grant" : null,
    };
  }
  if (change.isGranted) {
    // Columns granted one by one can also be taken back: that comes next.
    return { level: "full", isDirect: true, change, sources: allSources, next: direct.length > 0 ? "revoke" : "undo" };
  }
  return { level: privilegeLevel(otherSources), isDirect: false, change, sources: otherSources, next: "undo" };
}

/** The draft once this cell is clicked. */
export function toggleCell(index: AccessIndex, draft: AccessDraft, cell: PrivilegeCell): AccessDraft {
  const { next } = cellState(index, draft, cell);
  if (next === null) return draft;
  const changed = new Map(draft);
  if (next === "undo") changed.delete(keyOf(cell));
  else changed.set(keyOf(cell), { ...cell, isGranted: next === "grant" });
  return changed;
}

/** Give the privilege wherever it is missing; when it is everywhere, take
 *  back what was granted directly. */
export function toggleCells(index: AccessIndex, draft: AccessDraft, cells: PrivilegeCell[]): AccessDraft {
  const isMissing = (cell: PrivilegeCell) => cellState(index, draft, cell).level !== "full";
  const missing = cells.filter(isMissing);
  const wantsGrant = missing.some((cell) => isGrantablePrivilege(cell.privilege, index.access.server));
  const changed = new Map(draft);
  for (const cell of wantsGrant ? missing : cells) {
    if (!isGrantablePrivilege(cell.privilege, index.access.server)) continue;
    changed.delete(keyOf(cell));
    const undrafted = cellState(index, changed, cell);
    if (wantsGrant ? undrafted.next === "grant" : undrafted.isDirect) {
      changed.set(keyOf(cell), { ...cell, isGranted: wantsGrant });
    }
  }
  return changed;
}

/** What is left once these rights are taken back, wherever they were passed on. */
function withoutGrants(index: AccessIndex, revoked: PrivilegeChange[]): AccessIndex {
  if (revoked.length === 0) return index;
  const goneKeys = new Set(
    revoked.flatMap((change) =>
      [change.roleId, ...passedOnTo(index, change.roleId, change.table, change.privilege)].map((roleId) =>
        keyOf({ ...change, roleId }),
      ),
    ),
  );
  const table_grants = index.access.table_grants.filter(
    ({ role, table, privilege }) => !goneKeys.has(keyOf({ roleId: role, table, privilege })),
  );
  return indexAccess({ ...index.access, table_grants });
}

/** What the user should know before running the draft. */
export function draftWarnings(index: AccessIndex, draft: AccessDraft): string[] {
  const changes = [...draft.values()];
  const warnings: string[] = [];
  const revoked = changes.filter((change) => !change.isGranted);
  const afterwards = withoutGrants(index, revoked);
  const kept = revoked.filter(
    ({ roleId, table, privilege }) =>
      privilegeLevel(privilegeSources(afterwards, roleId, table, privilege)) !== "none",
  );
  if (kept.length > 0) {
    warnings.push(
      `${kept.length} of the rights taken back will still be there another way: hover the cell to see which.`,
    );
  }
  const losers = changes.flatMap((change) =>
    change.isGranted ? [] : passedOnTo(index, change.roleId, change.table, change.privilege),
  );
  if (losers.length > 0) warnings.push(`Also taken back from those it was passed on to: ${roleNames(index, losers)}.`);
  const isRefused = ({ table, privilege }: PrivilegeChange) => {
    const secured = index.tablesByName.get(table);
    return secured !== undefined && !canCurrentRoleGrant(index, secured, privilege);
  };
  if (changes.some(isRefused)) {
    warnings.push(
      `${index.access.current_role} may not change some of these rights: the server will refuse them, or ignore them.`,
    );
  }
  return warnings;
}

/** The draft without the changes made since, elsewhere. */
export function withoutSettledChanges(index: AccessIndex, draft: AccessDraft): AccessDraft {
  const isPending = (change: PrivilegeChange) => {
    if (!index.rolesById.has(change.roleId) || !index.tablesByName.has(change.table)) return false;
    const direct = directGrants(index, change.roleId, change.table, change.privilege);
    return change.isGranted ? !direct.some((grant) => !grant.columns) : direct.length > 0;
  };
  const pending = new Map([...draft].filter(([, change]) => isPending(change)));
  return pending.size === draft.size ? draft : pending;
}
