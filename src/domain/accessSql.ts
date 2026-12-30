/**
 * SQL that changes who may do what: `GRANT` and `REVOKE` on tables, roles
 * created, dropped, and given to one another. Like every generated
 * statement, it opens in a block for review: nothing here runs it, and no
 * password is ever written in it.
 *
 * Pure module: no React, no store, no Tauri.
 */
import type { AccessServer, RoleInfo, SecuredTable, TableGrant } from "../types";
import {
  closedSchema,
  closedSequences,
  directGrants,
  passedOnTo,
  roleLabel,
  roleNames,
  type AccessIndex,
} from "./access";
import type { DbEngine } from "./connections";
import { quoteIdent, quoteTableName, sqlLiteral } from "./sqlFormat";
import type { SchemaChange } from "./schemaChangeSql";

/** A privilege to give to a role on a table, or to take back. */
export interface PrivilegeChange {
  roleId: string;
  table: string;
  privilege: string;
  isGranted: boolean;
}

export interface NewRole {
  name: string;
  /** MySQL: where it may connect from. */
  host: string;
  canLogin: boolean;
}

export const ANY_HOST = "%";

function dialectOf(server: AccessServer): DbEngine {
  return server === "postgres" ? "postgres" : "mysql";
}

/** A role as `GRANT … TO` takes it. */
export function roleSql(role: Pick<RoleInfo, "name" | "host" | "kind">, server: AccessServer): string {
  if (role.kind === "everyone") return "PUBLIC";
  if (server === "postgres") return quoteIdent(role.name, "postgres");
  const name = sqlLiteral(role.name, "mysql");
  // A MariaDB role has no host, and refuses one.
  return role.kind === "role" && !role.host ? name : `${name}@${sqlLiteral(role.host ?? ANY_HOST, "mysql")}`;
}

/** The statements with these changes, one block for all of them. */
export function privilegeChangesSql(index: AccessIndex, changes: PrivilegeChange[]): SchemaChange {
  const { server } = index.access;
  const roleIds = [...new Set(changes.map((change) => change.roleId))];
  const allRevoked = changes.filter((change) => !change.isGranted);
  const statements = roleIds.flatMap((roleId) => {
    const role = index.rolesById.get(roleId);
    if (!role) return [];
    const ofRole = changes.filter((change) => change.roleId === roleId);
    const granted = ofRole.filter((change) => change.isGranted);
    const revoked = ofRole.filter((change) => !change.isGranted);
    return [
      ...(server === "postgres" ? prerequisiteGrants(index, role, granted) : []),
      ...grantStatements(role, granted, server),
      ...revokeStatements(index, role, revoked, granted, allRevoked),
    ];
  });
  const [firstRole] = roleIds.map((roleId) => index.rolesById.get(roleId));
  const subject = roleIds.length === 1 && firstRole ? roleLabel(firstRole) : `${roleIds.length} roles`;
  return { title: `Access of ${subject}`, sql: statements.join("\n") };
}

/** Changes to the same privileges, together: their tables fit one statement. */
function groupByPrivileges(changes: PrivilegeChange[]): { privileges: string[]; tables: string[] }[] {
  const privilegesByTable = new Map<string, string[]>();
  for (const { table, privilege } of changes) {
    privilegesByTable.set(table, [...(privilegesByTable.get(table) ?? []), privilege]);
  }
  const groups = new Map<string, { privileges: string[]; tables: string[] }>();
  for (const [table, privileges] of privilegesByTable) {
    const sorted = [...privileges].sort();
    const key = sorted.join();
    const group = groups.get(key) ?? { privileges: sorted, tables: [] };
    group.tables.push(table);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** What a PostgreSQL role lacks to use the tables: entering their schema,
 *  and drawing the numbers of `serial` columns to insert. */
function prerequisiteGrants(index: AccessIndex, role: RoleInfo, granted: PrivilegeChange[]): string[] {
  const roleName = roleSql(role, "postgres");
  const tablesOf = (changes: PrivilegeChange[]) =>
    [...new Set(changes.map((change) => change.table))]
      .map((name) => index.tablesByName.get(name))
      .filter((table): table is SecuredTable => table !== undefined);

  const schemas = new Set(
    tablesOf(granted).flatMap((table) => closedSchema(index, role.id, table)?.name ?? []),
  );
  const sequences = new Set(
    tablesOf(granted.filter((change) => change.privilege === "INSERT")).flatMap((table) =>
      closedSequences(index, role.id, table).map((sequence) => sequence.name),
    ),
  );
  return [
    ...[...schemas].map((schema) => `GRANT USAGE ON SCHEMA ${quoteIdent(schema, "postgres")} TO ${roleName};`),
    ...[...sequences].map(
      (sequence) => `GRANT USAGE ON SEQUENCE ${quoteTableName(sequence, "postgres")} TO ${roleName};`,
    ),
  ];
}

/** The tables of a statement: PostgreSQL takes several, MySQL only one. */
function targetLists(tables: string[], server: AccessServer): string[] {
  const names = tables.map((table) => quoteTableName(table, dialectOf(server)));
  return server === "postgres" ? [names.join(", ")] : names;
}

function grantStatements(role: RoleInfo, granted: PrivilegeChange[], server: AccessServer): string[] {
  return groupByPrivileges(granted).flatMap(({ privileges, tables }) =>
    targetLists(tables, server).map(
      (target) => `GRANT ${privileges.join(", ")} ON ${target} TO ${roleSql(role, server)};`,
    ),
  );
}

function revokeStatements(
  index: AccessIndex,
  role: RoleInfo,
  revoked: PrivilegeChange[],
  granted: PrivilegeChange[],
  allRevoked: PrivilegeChange[],
): string[] {
  return index.access.server === "postgres"
    ? postgresRevokes(index, role, revoked, allRevoked)
    : [...mysqlRevokes(index, role, revoked), ...grantOptionRevokes(index, role, revoked, granted)];
}

function mysqlRevokes(index: AccessIndex, role: RoleInfo, revoked: PrivilegeChange[]): string[] {
  const { server } = index.access;
  const from = `FROM ${roleSql(role, server)};`;
  const grantsOf = (change: PrivilegeChange) => directGrants(index, role.id, change.table, change.privilege);
  // Taking a privilege back on the table leaves the one on its columns.
  const onColumns = revoked.flatMap((change) =>
    grantsOf(change).flatMap((grant) =>
      grant.columns
        ? `REVOKE ${change.privilege} (${grant.columns.map((column) => quoteIdent(column, "mysql")).join(", ")}) ON ${quoteTableName(change.table, "mysql")} ${from}`
        : [],
    ),
  );
  const onTables = revoked.filter((change) => grantsOf(change).some((grant) => !grant.columns));
  return [
    ...groupByPrivileges(onTables).flatMap(({ privileges, tables }) =>
      targetLists(tables, server).map((target) => `REVOKE ${privileges.join(", ")} ON ${target} ${from}`),
    ),
    ...onColumns,
  ];
}

/** MySQL keeps the right to pass privileges on after the last one is gone:
 *  whatever is granted later could be passed on too. */
function grantOptionRevokes(
  index: AccessIndex,
  role: RoleInfo,
  revoked: PrivilegeChange[],
  granted: PrivilegeChange[],
): string[] {
  const { server, table_grants } = index.access;
  const losesEverything = (table: string) => {
    const held = table_grants.filter((grant) => grant.role === role.id && grant.table === table);
    const isRevoked = (privilege: string) =>
      revoked.some((change) => change.table === table && change.privilege === privilege);
    return (
      held.some((grant) => grant.is_grantable) &&
      held.every((grant) => isRevoked(grant.privilege)) &&
      !granted.some((change) => change.table === table)
    );
  };
  return [...new Set(revoked.map((change) => change.table))]
    .filter(losesEverything)
    .map((table) => `REVOKE GRANT OPTION ON ${quoteTableName(table, "mysql")} FROM ${roleSql(role, server)};`);
}

/** PostgreSQL only takes back what the acting role granted; for an owner or a
 *  superuser, what the owner granted. `allRevoked` is what the whole block
 *  takes back, from every role. */
function postgresRevokes(
  index: AccessIndex,
  role: RoleInfo,
  revoked: PrivilegeChange[],
  allRevoked: PrivilegeChange[],
): string[] {
  // Gone with its grantor's own right, by `CASCADE`: the grantor may have
  // nothing left to take it back with.
  const goesWithGrantor = (grant: TableGrant) =>
    passedOnTo(index, grant.grantor ?? "", grant.table, grant.privilege).includes(grant.role) &&
    allRevoked.some(
      (change) =>
        change.roleId === grant.grantor && change.table === grant.table && change.privilege === grant.privilege,
    );
  const byGrantor = new Map<string | null, PrivilegeChange[]>();
  for (const change of revoked) {
    const grants = directGrants(index, role.id, change.table, change.privilege).filter(
      (grant) => !goesWithGrantor(grant),
    );
    const grantors = new Set(grants.map((grant) => otherGrantor(index, grant)));
    for (const grantor of grantors) byGrantor.set(grantor, [...(byGrantor.get(grantor) ?? []), change]);
  }
  return [...byGrantor].flatMap(([grantor, changes]) => {
    const statements = revokesFromHolders(index, role, changes);
    if (grantor === null) return statements;
    return [
      `-- granted by ${commentText(grantor)}, who alone can take it back`,
      `SET ROLE ${quoteIdent(grantor, "postgres")};`,
      ...statements,
      "RESET ROLE;",
    ];
  });
}

/** `REVOKE`s from `role`, and with `CASCADE` from those it passed the right on
 *  to: PostgreSQL refuses to leave them with it. */
function revokesFromHolders(index: AccessIndex, role: RoleInfo, changes: PrivilegeChange[]): string[] {
  const holdersOf = (change: PrivilegeChange) => passedOnTo(index, role.id, change.table, change.privilege);
  const passedOn = changes.filter((change) => holdersOf(change).length > 0);
  const kept = changes.filter((change) => !passedOn.includes(change));
  const revokes = (group: PrivilegeChange[], ending: string) =>
    groupByPrivileges(group).map(
      ({ privileges, tables }) =>
        `REVOKE ${privileges.join(", ")} ON ${targetLists(tables, "postgres")[0]} FROM ${roleSql(role, "postgres")}${ending};`,
    );
  if (passedOn.length === 0) return revokes(kept, "");
  const holders = commentText(roleNames(index, passedOn.flatMap(holdersOf)));
  return [
    ...revokes(kept, ""),
    `-- CASCADE: also takes it back from those ${commentText(roleLabel(role))} passed it on to (${holders})`,
    ...revokes(passedOn, " CASCADE"),
  ];
}

/** Who to act as to take a grant back, or null when the connected role will do. */
function otherGrantor(index: AccessIndex, grant: TableGrant): string | null {
  const { access } = index;
  const isByOwner = grant.grantor === index.tablesByName.get(grant.table)?.owner;
  const isAdmin = index.rolesById.get(access.current_role)?.is_admin;
  if (!grant.grantor || isByOwner || (grant.grantor === access.current_role && !isAdmin)) return null;
  return grant.grantor;
}

/** A name in a `--` comment must not end its line. */
function commentText(name: string): string {
  return name.replace(/\s+/g, " ");
}

export function createRoleSql(role: NewRole, server: AccessServer): SchemaChange {
  const name = role.name.trim();
  if (server === "postgres") {
    const roleName = quoteIdent(name, "postgres");
    if (!role.canLogin) return { title: `Create role ${name}`, sql: `CREATE ROLE ${roleName};` };
    return {
      title: `Create role ${name}`,
      sql: `-- No password here: once created, set it from Access, on the role itself.\nCREATE ROLE ${roleName} LOGIN;`,
    };
  }
  if (!role.canLogin) return { title: `Create role ${name}`, sql: `CREATE ROLE ${sqlLiteral(name, "mysql")};` };
  const account = `${sqlLiteral(name, "mysql")}@${sqlLiteral(role.host.trim() || ANY_HOST, "mysql")}`;
  return {
    title: `Create user ${name}`,
    sql: `-- No password here: it stays locked until you set one from Access, on the account itself.\nCREATE USER ${account} ACCOUNT LOCK;`,
  };
}

/** Why a role can't be dropped from here, or null when it can. */
export function roleDropRefusal(index: AccessIndex, role: RoleInfo): string | null {
  if (role.kind === "everyone") return "PUBLIC stands for every role: it can't be dropped.";
  if (role.is_system) return "The server needs this role.";
  if (role.id === index.access.current_role) return "Graft is connected with this role.";
  return null;
}

export function dropRoleSql(index: AccessIndex, role: RoleInfo): SchemaChange | null {
  if (roleDropRefusal(index, role)) return null;
  const { server } = index.access;
  const name = roleSql(role, server);
  const title = `Drop ${roleLabel(role)}`;
  if (server !== "postgres") return { title, sql: `DROP ${role.kind === "role" ? "ROLE" : "USER"} ${name};` };
  const statements = [
    ...otherDatabasesNote(role),
    ...(role.owns_objects || role.holds_grants ? emptyRoleStatements(index, role) : []),
    `DROP ROLE ${name};`,
  ];
  return { title, sql: statements.join("\n") };
}

/** `DROP OWNED` only reaches the database it runs in. */
function otherDatabasesNote(role: RoleInfo): string[] {
  if (role.other_databases.length === 0) return [];
  const name = commentText(quoteIdent(role.name, "postgres"));
  return [
    `-- This role is also used in: ${commentText(role.other_databases.join(", "))}.`,
    "-- DROP ROLE fails until these two lines have been run there, connected to each one:",
    `--   REASSIGN OWNED BY ${name} TO CURRENT_USER;`,
    `--   DROP OWNED BY ${name};`,
  ];
}

/** Leave a PostgreSQL role with nothing in this database. */
function emptyRoleStatements(index: AccessIndex, role: RoleInfo): string[] {
  const { access } = index;
  const name = roleSql(role, "postgres");
  const isAdmin = index.rolesById.get(access.current_role)?.is_admin;
  const actsAsRole = (index.reachedRoles.get(access.current_role) ?? []).some(
    ({ id, isAutomatic }) => id === role.id && isAutomatic,
  );
  // `DROP OWNED` leaves the grants that neither the owner nor the connected role made.
  const madeByOthers = access.table_grants
    .filter((grant) => grant.role === role.id && otherGrantor(index, grant) !== null)
    .map(({ table, privilege }) => ({ roleId: role.id, table, privilege, isGranted: false }));
  const passedOn = access.table_grants
    .filter((grant) => grant.role === role.id)
    .flatMap((grant) => passedOnTo(index, role.id, grant.table, grant.privilege));
  return [
    ...(isAdmin || actsAsRole
      ? []
      : ["-- Only a member of the role may hand over what it has.", `GRANT ${name} TO CURRENT_USER;`]),
    ...postgresRevokes(index, role, madeByOthers, madeByOthers),
    ...(role.owns_objects
      ? ["-- What it owns in this database becomes yours.", `REASSIGN OWNED BY ${name} TO CURRENT_USER;`]
      : []),
    // Once its objects are handed over, only its rights are left to drop.
    "-- Takes back the rights that owners gave it in this database.",
    ...(passedOn.length > 0
      ? [`-- Also takes them back from those it passed them on to (${commentText(roleNames(index, passedOn))}).`]
      : []),
    `DROP OWNED BY ${name};`,
  ];
}

/** Make `member` a member of `role`, or no longer one. */
export function membershipSql(index: AccessIndex, role: RoleInfo, member: RoleInfo, isMember: boolean): SchemaChange {
  const { server } = index.access;
  const [roleName, memberName] = [roleSql(role, server), roleSql(member, server)];
  if (!isMember) {
    return {
      title: `Remove ${roleLabel(member)} from ${roleLabel(role)}`,
      sql: `REVOKE ${roleName} FROM ${memberName};`,
    };
  }
  const activation = server === "postgres" || member.kind !== "user" ? [] : [defaultRoleSql(index, role, member)];
  return {
    title: `Add ${roleLabel(member)} to ${roleLabel(role)}`,
    sql: [`GRANT ${roleName} TO ${memberName};`, ...activation].join("\n"),
  };
}

/** On MySQL and MariaDB, a role gives nothing until it is active: make it so
 *  at each login, without losing the roles that already are. */
function defaultRoleSql(index: AccessIndex, role: RoleInfo, member: RoleInfo): string {
  const { server, memberships } = index.access;
  const activeRoles = memberships
    .filter((membership) => membership.member === member.id && membership.is_automatic)
    .map((membership) => index.rolesById.get(membership.role))
    .filter((active): active is RoleInfo => active !== undefined && active.id !== role.id);
  const memberName = roleSql(member, server);
  if (server === "mariadb") {
    const statement = `SET DEFAULT ROLE ${roleSql(role, server)} FOR ${memberName};`;
    const [current] = activeRoles;
    // MariaDB has a single default role: replacing it is the user's call.
    return current
      ? `-- ${commentText(roleLabel(current))} is active at login, and MariaDB allows one: uncomment to replace it.\n-- ${commentText(statement)}`
      : statement;
  }
  const defaults = [...activeRoles, role].map((active) => roleSql(active, server)).join(", ");
  return `SET DEFAULT ROLE ${defaults} TO ${memberName};`;
}
