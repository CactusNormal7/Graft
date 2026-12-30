import { useMemo } from "react";
import { RefreshCw, ShieldCheck, UserRound, UsersRound } from "lucide-react";
import { isListedRole, roleLabel } from "../../domain/access";
import { activeAccess, activeAccessError } from "../../store/slices/accessSlice";
import { useGraftStore } from "../../store/useGraftStore";
import type { RoleInfo } from "../../types";
import { SidebarSection } from "../SidebarSection";

/** The explorer's list of roles; absent on SQLite, which has none. */
export function AccessSection({ filter }: { filter: string }) {
  const access = useGraftStore(activeAccess);
  const error = useGraftStore(activeAccessError);
  const actions = useGraftStore.getState;
  const listedRoles = useMemo(() => access?.roles.filter((role) => isListedRole(access, role)) ?? [], [access]);
  const visibleRoles = listedRoles.filter((role) => roleLabel(role).toLowerCase().includes(filter));
  if (!access && !error) return null;

  return (
    <SidebarSection
      title="Access"
      count={listedRoles.length}
      action={
        <>
          <button
            className="icon-button icon-button--xs"
            title="Refresh roles and privileges"
            onClick={() => void actions().refreshAccess()}
          >
            <RefreshCw size={12} />
          </button>
          <button
            className="icon-button icon-button--xs"
            title="Roles and privileges"
            disabled={!access}
            onClick={() => actions().openAccess()}
          >
            <ShieldCheck size={12} />
          </button>
        </>
      }
    >
      {error && (
        <p className="sidebar__empty is-warning" title={error}>
          Roles could not be read: {error}
        </p>
      )}
      {access && visibleRoles.length === 0 && <p className="sidebar__empty">No match for “{filter}”.</p>}
      {visibleRoles.map((role) => {
        const Icon = role.kind === "user" ? UserRound : UsersRound;
        return (
          <button
            key={role.id}
            className="sidebar-item"
            title="See and change its rights"
            onClick={() => actions().openAccess({ kind: "role", id: role.id })}
          >
            <Icon size={12} className="sidebar-item__icon schema-routine__icon" />
            <span className="sidebar-item__name">{roleLabel(role)}</span>
            <span className="schema-table__count">
              {describeRole(role, role.id === access?.current_role)}
            </span>
          </button>
        );
      })}
    </SidebarSection>
  );
}

/** `admin · you`, `user`, `user · no login`. */
function describeRole(role: RoleInfo, isConnected: boolean): string {
  if (role.kind === "everyone") return "everyone";
  const kind = role.is_admin ? "admin" : role.kind;
  if (isConnected) return `${kind} · you`;
  return role.kind === "user" && !role.can_login ? `${kind} · no login` : kind;
}
