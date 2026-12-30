/**
 * What each role may do on each table, and why: granted to it, inherited
 * from a role it belongs to, given to everyone, or following from being the
 * owner or an administrator. The backend only lists grants where they were
 * made (`DatabaseAccess`); this module follows memberships from there.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { AccessServer, DatabaseAccess, RoleInfo, SecuredObject, SecuredTable, TableGrant, WideGrant } from "../types";

/** The privileges most people look for, shown first. */
export const MAIN_PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE"];
const POSTGRES_OTHER_PRIVILEGES = ["TRUNCATE", "REFERENCES", "TRIGGER"];
/** Came with PostgreSQL 17: listed only where some role holds it. */
const POSTGRES_MAINTAIN = "MAINTAIN";
const MYSQL_OTHER_PRIVILEGES = ["CREATE", "ALTER", "INDEX", "REFERENCES", "TRIGGER", "CREATE VIEW", "SHOW VIEW"];
/** Deleting the table itself. A privilege on MySQL; on PostgreSQL it can't be
 *  granted: it comes with owning the table or its schema. */
export const DROP_PRIVILEGE = "DROP";

/** PostgreSQL's predefined roles that reach every table. */
const PREDEFINED_ROLE_PRIVILEGES: Record<string, string[]> = {
  pg_read_all_data: ["SELECT"],
  pg_write_all_data: ["INSERT", "UPDATE", "DELETE"],
  pg_maintain: [POSTGRES_MAINTAIN],
};
/** Those that may also enter every schema. */
const SCHEMA_READING_ROLES = ["pg_read_all_data", "pg_write_all_data"];

/** One reason a role has a privilege. */
export interface PrivilegeSource {
  kind: "grant" | "database" | "server" | "owner" | "schemaOwner" | "admin" | "predefined";
  /** The roles it comes through, nearest first; empty when it is the role's own. */
  via: string[];
  /** False when the role must `SET ROLE` before using it. */
  isAutomatic: boolean;
  /** The only columns it covers; absent for the whole table. */
  columns?: string[];
  /** The role holding the grant may give it to others. */
  isGrantable?: boolean;
}

/** What a role has of one privilege on one table, most complete first:
 *  the whole table, some columns, only after a `SET ROLE`, nothing. */
export type PrivilegeLevel = "full" | "columns" | "onDemand" | "none";

interface ReachedRole {
  id: string;
  via: string[];
  isAutomatic: boolean;
}

/** `DatabaseAccess`, arranged to answer about one role and one table. */
export interface AccessIndex {
  access: DatabaseAccess;
  rolesById: Map<string, RoleInfo>;
  tablesByName: Map<string, SecuredTable>;
  /** Each role with those whose privileges it can use, itself first. */
  reachedRoles: Map<string, ReachedRole[]>;
  tableGrants: Map<string, TableGrant[]>;
  wideGrants: Map<string, WideGrant[]>;
}

const KEY_SEPARATOR = "\u0000";
const grantKey = (...parts: string[]) => parts.join(KEY_SEPARATOR);

function groupBy<Item>(items: Item[], keyOf: (item: Item) => string): Map<string, Item[]> {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export function indexAccess(access: DatabaseAccess): AccessIndex {
  const membershipsByMember = groupBy(access.memberships, (membership) => membership.member);
  const everyone = access.roles.find((role) => role.kind === "everyone");

  const reachedFrom = (roleId: string): ReachedRole[] => {
    const reached: ReachedRole[] = [{ id: roleId, via: [], isAutomatic: true }];
    if (everyone && everyone.id !== roleId) reached.push({ id: everyone.id, via: [everyone.id], isAutomatic: true });
    const seen = new Set(reached.map(({ id }) => id));
    // Automatic paths first: a role reached both ways is reached automatically.
    for (const followsAll of [false, true]) {
      for (let position = 0; position < reached.length; position += 1) {
        const from = reached[position];
        for (const membership of membershipsByMember.get(from.id) ?? []) {
          if (seen.has(membership.role) || !(followsAll || membership.is_automatic)) continue;
          seen.add(membership.role);
          reached.push({
            id: membership.role,
            via: [...from.via, membership.role],
            isAutomatic: from.isAutomatic && membership.is_automatic,
          });
        }
      }
    }
    return reached;
  };

  return {
    access,
    rolesById: new Map(access.roles.map((role) => [role.id, role])),
    tablesByName: new Map(access.tables.map((table) => [table.name, table])),
    reachedRoles: new Map(access.roles.map((role) => [role.id, reachedFrom(role.id)])),
    tableGrants: groupBy(access.table_grants, (grant) => grantKey(grant.role, grant.table, grant.privilege)),
    wideGrants: groupBy(access.wide_grants, (grant) => grantKey(grant.role, grant.privilege)),
  };
}

/** The privileges to show for this server, the main ones first. */
export function privilegesOf(access: DatabaseAccess): string[] {
  if (access.server !== "postgres") return [...MAIN_PRIVILEGES, DROP_PRIVILEGE, ...MYSQL_OTHER_PRIVILEGES];
  const hasMaintain = access.table_grants.some((grant) => grant.privilege === POSTGRES_MAINTAIN);
  return [...MAIN_PRIVILEGES, DROP_PRIVILEGE, ...POSTGRES_OTHER_PRIVILEGES, ...(hasMaintain ? [POSTGRES_MAINTAIN] : [])];
}

/** Whether `GRANT` can give it: PostgreSQL ties dropping a table to owning it. */
export function isGrantablePrivilege(privilege: string, server: AccessServer): boolean {
  return server !== "postgres" || privilege !== DROP_PRIVILEGE;
}

/** The role's own grants of a privilege on a table, not what it inherits. */
export function directGrants(index: AccessIndex, roleId: string, table: string, privilege: string): TableGrant[] {
  return index.tableGrants.get(grantKey(roleId, table, privilege)) ?? [];
}

/** The roles that hold this privilege because `roleId` passed it on, and those
 *  they passed it to: PostgreSQL takes it back from all of them at once. */
export function passedOnTo(index: AccessIndex, roleId: string, table: string, privilege: string): string[] {
  // An owner can always grant: nothing depends on the rights it gave itself.
  const owner = index.tablesByName.get(table)?.owner;
  if (owner === undefined || owner === roleId) return [];
  const grants = index.access.table_grants.filter((grant) => grant.table === table && grant.privilege === privilege);
  const reached = new Set([roleId]);
  for (const grantor of reached) {
    for (const grant of grants) if (grant.grantor === grantor) reached.add(grant.role);
  }
  reached.delete(roleId);
  return [...reached];
}

/** Everything that gives `roleId` this privilege on this table. */
export function privilegeSources(
  index: AccessIndex,
  roleId: string,
  tableName: string,
  privilege: string,
): PrivilegeSource[] {
  const { server, schemas } = index.access;
  const table = index.tablesByName.get(tableName);
  const sources: PrivilegeSource[] = [];
  const schemaOwner = schemas.find((schema) => schema.name === table?.schema)?.owner;
  for (const { id, via, isAutomatic } of index.reachedRoles.get(roleId) ?? []) {
    for (const grant of directGrants(index, id, tableName, privilege)) {
      const isOwn = id === table?.owner && !grant.columns;
      sources.push({
        kind: isOwn ? "owner" : "grant",
        via,
        isAutomatic,
        ...(grant.columns ? { columns: grant.columns } : {}),
        ...(grant.is_grantable && !isOwn ? { isGrantable: true } : {}),
      });
    }
    for (const grant of index.wideGrants.get(grantKey(id, privilege)) ?? []) {
      sources.push({ kind: grant.level, via, isAutomatic });
    }
    if (server !== "postgres") continue;
    // Written in no grant, and never inherited: a member has to act as the superuser.
    if (index.rolesById.get(id)?.is_admin) sources.push({ kind: "admin", via, isAutomatic: id === roleId });
    if (privilege === DROP_PRIVILEGE && id === table?.owner) sources.push({ kind: "owner", via, isAutomatic });
    else if (privilege === DROP_PRIVILEGE && id === schemaOwner) sources.push({ kind: "schemaOwner", via, isAutomatic });
    if (PREDEFINED_ROLE_PRIVILEGES[id]?.includes(privilege)) sources.push({ kind: "predefined", via, isAutomatic });
  }
  return sources;
}

export function privilegeLevel(sources: PrivilegeSource[]): PrivilegeLevel {
  if (sources.some((source) => source.isAutomatic && !source.columns)) return "full";
  if (sources.some((source) => source.isAutomatic)) return "columns";
  return sources.length > 0 ? "onDemand" : "none";
}

/** Whether the role can use a schema or sequence without a `SET ROLE`. */
function canUse(index: AccessIndex, roleId: string, object: SecuredObject, predefinedRoles: string[]): boolean {
  if (index.rolesById.get(roleId)?.is_admin) return true;
  return (index.reachedRoles.get(roleId) ?? []).some(
    ({ id, isAutomatic }) => isAutomatic && (object.users.includes(id) || predefinedRoles.includes(id)),
  );
}

/** The schema of `table` when the role may not enter it: no privilege on the
 *  table works then. */
export function closedSchema(index: AccessIndex, roleId: string, table: SecuredTable): SecuredObject | null {
  const schema = index.access.schemas.find((candidate) => candidate.name === table.schema);
  return schema && !canUse(index, roleId, schema, SCHEMA_READING_ROLES) ? schema : null;
}

/** The sequences an INSERT into `table` draws from and the role may not use. */
export function closedSequences(index: AccessIndex, roleId: string, table: SecuredTable): SecuredObject[] {
  return table.sequences.filter((sequence) => !canUse(index, roleId, sequence, []));
}

/** Whether the connected account may grant this privilege on this table.
 *  PostgreSQL may only warn when it can't, and report a success. */
export function canCurrentRoleGrant(index: AccessIndex, table: SecuredTable, privilege: string): boolean {
  const { access } = index;
  const current = index.rolesById.get(access.current_role);
  if (access.server === "postgres" && current?.is_admin) return true;
  return (index.reachedRoles.get(access.current_role) ?? []).some(
    ({ id, isAutomatic }) =>
      isAutomatic &&
      ((table.owner !== undefined && id === table.owner) ||
        directGrants(index, id, table.name, privilege).some((grant) => grant.is_grantable && !grant.columns) ||
        (index.wideGrants.get(grantKey(id, privilege)) ?? []).some((grant) => grant.is_grantable)),
  );
}

/** How the role is written for people: `bob`, `bob@10.%`. */
export function roleLabel(role: RoleInfo): string {
  return role.host ? `${role.name}@${role.host}` : role.name;
}

/** These roles' names, each once: `ann, bob`. */
export function roleNames(index: AccessIndex, roleIds: string[]): string {
  const labels = [...new Set(roleIds)].map((id) => {
    const role = index.rolesById.get(id);
    return role ? roleLabel(role) : id;
  });
  return labels.join(", ");
}

const SOURCE_TEXT: Record<PrivilegeSource["kind"], string> = {
  grant: "granted on this table",
  database: "granted on the whole database",
  server: "granted on the whole server",
  owner: "it owns the table",
  schemaOwner: "it owns the schema",
  admin: "administrator: may do everything",
  predefined: "predefined role: reaches every table",
};

/** Why a role has a privilege, in a few words:
 *  `through reporting → analysts: granted on this table`. */
export function describeSource(index: AccessIndex, source: PrivilegeSource): string {
  const labels = source.via.map((id) => {
    const role = index.rolesById.get(id);
    return role ? roleLabel(role) : id;
  });
  const reason = source.columns
    ? `granted on ${source.columns.length === 1 ? "column" : "columns"} ${source.columns.join(", ")}`
    : SOURCE_TEXT[source.kind];
  const path = labels.length > 0 ? `through ${labels.join(" → ")}: ` : "";
  const grantOption = source.isGrantable ? ", and may grant it to others" : "";
  return `${path}${reason}${grantOption}${source.isAutomatic ? "" : " (only after SET ROLE)"}`;
}

/** Roles worth listing: those the server made for itself are left out. */
export function isListedRole(access: DatabaseAccess, role: RoleInfo): boolean {
  return !role.is_system || role.id === access.current_role;
}
