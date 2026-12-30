import { useCallback, useEffect, useMemo, useState } from "react";
import { Eye, Search, Table2, UserPlus, UserRound, UsersRound } from "lucide-react";
import {
  DROP_PRIVILEGE,
  MAIN_PRIVILEGES,
  closedSchema,
  indexAccess,
  isListedRole,
  privilegeLevel,
  privilegeSources,
  privilegesOf,
  roleLabel,
  type AccessIndex,
} from "../../domain/access";
import {
  EMPTY_DRAFT,
  draftWarnings,
  toggleCell,
  toggleCells,
  withoutSettledChanges,
  type AccessDraft,
} from "../../domain/accessDraft";
import { privilegeChangesSql } from "../../domain/accessSql";
import { describeConnection } from "../../domain/connections";
import type { SchemaChange } from "../../domain/schemaChangeSql";
import { confirmDialog } from "../../native";
import { activeConnection } from "../../store/projectSnapshot";
import { activeAccess, activeAccessError, type AccessSubject } from "../../store/slices/accessSlice";
import { useGraftStore } from "../../store/useGraftStore";
import type { DatabaseAccess, RoleInfo, SecuredTable } from "../../types";
import { Modal } from "../ui/Modal";
import { NewRoleForm } from "./NewRoleForm";
import { PrivilegeMatrix, type MatrixRow } from "./PrivilegeMatrix";
import { RolePanel } from "./RolePanel";

const ICON_SIZE = 13;

/** Who may do what on the explored database, by role or by table. Changes
 *  are drafted here, then written in a single block to review and run. */
export function AccessModal() {
  const isOpen = useGraftStore((s) => s.isAccessOpen);
  const access = useGraftStore(activeAccess);
  const error = useGraftStore(activeAccessError);
  if (!isOpen) return null;
  if (access) return <AccessWindow access={access} />;
  return (
    <Modal title="Access" onClose={useGraftStore.getState().closeAccess}>
      <p className="text-muted">{error ? `Roles could not be read: ${error}` : "Reading roles and privileges…"}</p>
    </Modal>
  );
}

function AccessWindow({ access }: { access: DatabaseAccess }) {
  const connection = useGraftStore(activeConnection);
  const initialSubject = useGraftStore((s) => s.accessSubject);
  const index = useMemo(() => indexAccess(access), [access]);
  const [subject, setSubject] = useState<AccessSubject>(
    initialSubject ?? { kind: "role", id: access.current_role },
  );
  const [draft, setDraft] = useState<AccessDraft>(EMPTY_DRAFT);
  const [isCreating, setCreating] = useState(false);
  const [showsAllPrivileges, setShowsAllPrivileges] = useState(false);
  const [rowFilter, setRowFilter] = useState("");

  useEffect(() => setDraft((current) => withoutSettledChanges(index, current)), [index]);

  const close = useCallback(async () => {
    const isConfirmed =
      draft.size === 0 ||
      (await confirmDialog("Discard these changes?", `${draft.size} change(s) to rights were not written in a block.`, "Discard"));
    if (isConfirmed) useGraftStore.getState().closeAccess();
  }, [draft]);
  const closeFromModal = useCallback(() => void close(), [close]);

  /** Leave the window for the block that holds this change; the rights
   *  drafted meanwhile would be lost with it, so ask. */
  const review = async (change: SchemaChange) => {
    const isConfirmed =
      draft.size === 0 ||
      (await confirmDialog("Leave these changes?", `${draft.size} change(s) to rights are not in this block, and will be lost.`, "Continue"));
    if (isConfirmed) openInBlock(change);
  };

  const select = (selected: AccessSubject) => {
    setSubject(selected);
    setCreating(false);
    setRowFilter("");
  };

  const role = subject.kind === "role" ? index.rolesById.get(subject.id) : undefined;
  const table = subject.kind === "table" ? index.tablesByName.get(subject.id) : undefined;
  const allPrivileges = privilegesOf(access);
  const privileges = showsAllPrivileges ? allPrivileges : [...MAIN_PRIVILEGES, DROP_PRIVILEGE];
  const allRows = useMemo(
    () => (role ? rowsOfRole(index, role) : table ? rowsOfTable(index, table) : []),
    [index, role, table],
  );
  const rows = allRows.filter((row) => row.label.toLowerCase().includes(rowFilter.trim().toLowerCase()));

  return (
    <Modal
      title="Access"
      subtitle={describeConnection(connection)}
      width="full"
      onClose={closeFromModal}
      footer={
        <>
          <DraftSummary index={index} draft={draft} />
          <button className="button" disabled={draft.size === 0} onClick={() => setDraft(EMPTY_DRAFT)}>
            Reset
          </button>
          <button
            className="button button--primary"
            disabled={draft.size === 0}
            onClick={() => openInBlock(privilegeChangesSql(index, [...draft.values()]))}
          >
            Review SQL
          </button>
        </>
      }
    >
      {access.notes.map((note) => (
        <p key={note} className="access-note">
          {note}
        </p>
      ))}
      <div className="access-layout">
        <SubjectList index={index} subject={isCreating ? null : subject} kind={subject.kind} onSelect={select} onCreate={() => setCreating(true)} />
        <div className="access-panel">
          {isCreating ? (
            <NewRoleForm server={access.server} onReview={(change) => void review(change)} onCancel={() => setCreating(false)} />
          ) : (
            <>
              {role && <RolePanel key={role.id} index={index} role={role} onReview={(change) => void review(change)} />}
              {table && <TableHeader index={index} table={table} />}
              {!role && !table && <p className="access-panel__empty">Pick a role or a table on the left.</p>}
              {(role || table) && (
                <>
                  <div className="access-panel__tools">
                    <SearchField placeholder={role ? "Filter tables" : "Filter roles"} value={rowFilter} onChange={setRowFilter} />
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={showsAllPrivileges}
                        onChange={(event) => setShowsAllPrivileges(event.target.checked)}
                      />
                      All privileges
                    </label>
                  </div>
                  <PrivilegeMatrix
                    index={index}
                    draft={draft}
                    rowTitle={role ? "Table" : "Role"}
                    rows={rows}
                    privileges={privileges}
                    onToggle={(cell) => setDraft((current) => toggleCell(index, current, cell))}
                    onToggleColumn={(cells) => setDraft((current) => toggleCells(index, current, cells))}
                  />
                </>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

function openInBlock(change: SchemaChange) {
  const { closeAccess, openSqlBlock } = useGraftStore.getState();
  closeAccess();
  openSqlBlock({ ...change, blockType: "migration" });
}

function rowsOfRole(index: AccessIndex, role: RoleInfo): MatrixRow[] {
  return index.access.tables.map((table) => ({
    roleId: role.id,
    table: table.name,
    label: table.name,
    warning: schemaWarning(index, role, table),
  }));
}

/** Those with a right on the table first: that is who one looks for. */
function rowsOfTable(index: AccessIndex, table: SecuredTable): MatrixRow[] {
  const listedRoles = index.access.roles.filter((role) => isListedRole(index.access, role));
  const withRights = listedRoles.filter((role) => hasRights(index, role, table));
  const others = listedRoles.filter((role) => !withRights.includes(role));
  return [...withRights, ...others].map((role) => ({
    roleId: role.id,
    table: table.name,
    label: roleLabel(role),
    warning: schemaWarning(index, role, table),
  }));
}

function hasRights(index: AccessIndex, role: RoleInfo, table: SecuredTable): boolean {
  return privilegesOf(index.access).some(
    (privilege) => privilegeLevel(privilegeSources(index, role.id, table.name, privilege)) !== "none",
  );
}

function schemaWarning(index: AccessIndex, role: RoleInfo, table: SecuredTable): string | undefined {
  const schema = closedSchema(index, role.id, table);
  if (!schema || role.kind === "everyone" || !hasRights(index, role, table)) return undefined;
  return `These rights don't work yet: ${roleLabel(role)} may not enter the schema ${schema.name}. Granting any right here adds it.`;
}

function TableHeader({ index, table }: { index: AccessIndex; table: SecuredTable }) {
  const owner = table.owner !== undefined ? index.rolesById.get(table.owner) : undefined;
  return (
    <header className="access-role__header">
      <h3 className="access-role__name">{table.name}</h3>
      <span className="access-badge">{table.kind}</span>
      {owner && <span className="access-badge">owned by {roleLabel(owner)}</span>}
    </header>
  );
}

function DraftSummary({ index, draft }: { index: AccessIndex; draft: AccessDraft }) {
  const warnings = useMemo(() => draftWarnings(index, draft), [index, draft]);
  return (
    <div className="access-summary">
      <span className="text-muted">
        {draft.size === 0 ? "Click a right to give it or take it back: nothing is run." : `${draft.size} change${draft.size > 1 ? "s" : ""} to review`}
      </span>
      {warnings.map((warning) => (
        <span key={warning} className="access-summary__warning">
          {warning}
        </span>
      ))}
    </div>
  );
}

interface SearchFieldProps {
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}

function SearchField({ placeholder, value, onChange }: SearchFieldProps) {
  return (
    <label className="access-search">
      <Search size={ICON_SIZE} />
      <input placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

interface SubjectListProps {
  index: AccessIndex;
  subject: AccessSubject | null;
  kind: AccessSubject["kind"];
  onSelect: (subject: AccessSubject) => void;
  onCreate: () => void;
}

/** The left column: every role, or every table. */
function SubjectList({ index, subject, kind, onSelect, onCreate }: SubjectListProps) {
  const { access } = index;
  const [filter, setFilter] = useState("");
  const listedRoles = access.roles.filter((role) => isListedRole(access, role));
  const matches = (label: string) => label.toLowerCase().includes(filter.trim().toLowerCase());
  const items =
    kind === "role"
      ? listedRoles.map((role) => ({
          id: role.id,
          label: roleLabel(role),
          icon: role.kind === "user" ? <UserRound size={ICON_SIZE} /> : <UsersRound size={ICON_SIZE} />,
        }))
      : access.tables.map((table) => ({
          id: table.name,
          label: table.name,
          icon: table.kind === "view" ? <Eye size={ICON_SIZE} /> : <Table2 size={ICON_SIZE} />,
        }));

  const showKind = (shown: AccessSubject["kind"]) => {
    if (shown === kind) return;
    setFilter("");
    onSelect({ kind: shown, id: shown === "role" ? access.current_role : (access.tables[0]?.name ?? "") });
  };

  return (
    <nav className="access-subjects">
      <div className="segmented segmented--large">
        <button className={`segmented__option${kind === "role" ? " is-active" : ""}`} onClick={() => showKind("role")}>
          Roles
        </button>
        <button className={`segmented__option${kind === "table" ? " is-active" : ""}`} onClick={() => showKind("table")}>
          Tables
        </button>
      </div>
      <SearchField placeholder="Filter" value={filter} onChange={setFilter} />
      <div className="access-subjects__list">
        {items
          .filter((item) => matches(item.label))
          .map((item) => (
            <button
              key={item.id}
              className={`sidebar-item${subject?.id === item.id ? " is-active" : ""}`}
              title={item.label}
              onClick={() => onSelect({ kind, id: item.id })}
            >
              <span className="sidebar-item__icon">{item.icon}</span>
              <span className="sidebar-item__name">{item.label}</span>
            </button>
          ))}
      </div>
      {kind === "role" && (
        <button className="button" onClick={onCreate}>
          <UserPlus size={ICON_SIZE} /> New role…
        </button>
      )}
    </nav>
  );
}
