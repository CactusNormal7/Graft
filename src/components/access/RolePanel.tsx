import { useState, type FormEvent } from "react";
import { KeyRound, Plus, Trash2, X } from "lucide-react";
import { isListedRole, roleLabel, type AccessIndex } from "../../domain/access";
import { dropRoleSql, membershipSql, roleDropRefusal } from "../../domain/accessSql";
import type { SchemaChange } from "../../domain/schemaChangeSql";
import { useGraftStore } from "../../store/useGraftStore";
import type { RoleInfo } from "../../types";

const ICON_SIZE = 13;

interface RolePanelProps {
  index: AccessIndex;
  role: RoleInfo;
  /** Open a change in a block for review. */
  onReview: (change: SchemaChange) => void;
}

/** What a role is, the roles it belongs to, and what can be done with it. */
export function RolePanel({ index, role, onReview }: RolePanelProps) {
  const [isPasswordOpen, setPasswordOpen] = useState(false);
  const dropRefusal = roleDropRefusal(index, role);
  const drop = () => {
    const change = dropRoleSql(index, role);
    if (change) onReview(change);
  };

  return (
    <section className="access-role">
      <header className="access-role__header">
        <h3 className="access-role__name">{roleLabel(role)}</h3>
        <RoleBadges index={index} role={role} />
        <span className="modal__footer-spacer" />
        {role.kind === "user" && !role.is_system && (
          <button className="button" onClick={() => setPasswordOpen(!isPasswordOpen)}>
            <KeyRound size={ICON_SIZE} /> Set password…
          </button>
        )}
        {!dropRefusal && (
          <button className="button button--danger" title="Opens the DROP in a block: nothing is run" onClick={drop}>
            <Trash2 size={ICON_SIZE} /> Drop…
          </button>
        )}
      </header>
      {isPasswordOpen && <PasswordForm key={role.id} index={index} role={role} onDone={() => setPasswordOpen(false)} />}
      {role.kind !== "everyone" && <Memberships index={index} role={role} onReview={onReview} />}
    </section>
  );
}

function RoleBadges({ index, role }: { index: AccessIndex; role: RoleInfo }) {
  if (role.kind === "everyone") return <span className="access-badge">what it has, every role has</span>;
  return (
    <>
      <span className="access-badge">{role.can_login ? "can connect" : "can't connect"}</span>
      {role.is_admin && <span className="access-badge is-admin">administrator</span>}
      {role.id === index.access.current_role && <span className="access-badge">connected with it</span>}
    </>
  );
}

function PasswordForm({ index, role, onDone }: { index: AccessIndex; role: RoleInfo; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [isSaving, setSaving] = useState(false);
  // A PostgreSQL user kept out of this database isn't locked: a password won't let it in.
  const isUnlocking = !role.can_login && index.access.server !== "postgres";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || isSaving) return;
    setSaving(true);
    const isChanged = await useGraftStore.getState().changeRolePassword(role, password);
    setSaving(false);
    if (isChanged) onDone();
  };

  return (
    <form className="access-form" onSubmit={(event) => void submit(event)}>
      <label className="field">
        <span className="field__label">New password</span>
        <span className="input-with-button">
          <input
            autoFocus
            className="input"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button className="button button--primary" type="submit" disabled={!password || isSaving}>
            {isUnlocking ? "Set and unlock" : "Set password"}
          </button>
        </span>
        <span className="field__hint">
          Changed right away, without a block, so that it is never written in one nor in the project file.
          {isUnlocking && " The account is locked: it will be able to connect."}
        </span>
      </label>
    </form>
  );
}

function Memberships({ index, role, onReview }: RolePanelProps) {
  const { access, rolesById } = index;
  const known = (id: string) => rolesById.get(id) ?? null;
  const joined = access.memberships.filter((membership) => membership.member === role.id);
  const members = access.memberships.flatMap((membership) =>
    membership.role === role.id ? (known(membership.member) ?? []) : [],
  );
  const joinedIds = new Set(joined.map((membership) => membership.role));
  // The server refuses circles, and on MySQL only roles are meant to be given.
  const canJoin = (candidate: RoleInfo) =>
    candidate.id !== role.id &&
    candidate.kind !== "everyone" &&
    (access.server === "postgres" || candidate.kind === "role") &&
    !joinedIds.has(candidate.id) &&
    !index.reachedRoles.get(candidate.id)?.some(({ id }) => id === role.id);
  const choices = access.roles.filter((candidate) => canJoin(candidate) && (isListedRole(access, candidate) || access.server === "postgres"));

  return (
    <div className="access-role__memberships">
      <span className="access-role__caption">Member of</span>
      {joined.map((membership) => {
        const granted = known(membership.role);
        return (
          <span
            key={membership.role}
            className="tag-chip"
            title={membership.is_automatic ? "It has this role's rights" : "It has this role's rights only after SET ROLE"}
          >
            {granted ? roleLabel(granted) : membership.role}
            {!membership.is_automatic && " (on demand)"}
            {granted && (
              <button
                className="access-chip__remove"
                title="Remove from this role: opens a block to review"
                onClick={() => onReview(membershipSql(index, granted, role, false))}
              >
                <X size={11} />
              </button>
            )}
          </span>
        );
      })}
      {joined.length === 0 && <span className="text-muted">no role</span>}
      {choices.length > 0 && (
        <select
          className="access-role__join"
          aria-label="Add to a role"
          value=""
          onChange={(event) => {
            const granted = known(event.target.value);
            if (granted) onReview(membershipSql(index, granted, role, true));
          }}
        >
          <option value="">+ Add to a role…</option>
          {choices.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {roleLabel(candidate)}
            </option>
          ))}
        </select>
      )}
      {members.length > 0 && (
        <span className="access-role__members" title={members.map(roleLabel).join(", ")}>
          <Plus size={11} /> {members.length} member{members.length > 1 ? "s" : ""}: {members.map(roleLabel).join(", ")}
        </span>
      )}
    </div>
  );
}
