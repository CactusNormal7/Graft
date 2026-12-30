import type { DatabaseAccess, RoleInfo, SecuredTable } from "../types";

/** Shorthand for a role in test accesses. */
export function role(id: string, fields: Partial<RoleInfo> = {}): RoleInfo {
  return {
    id,
    name: id,
    kind: "user",
    can_login: true,
    is_admin: false,
    is_system: false,
    owns_objects: false,
    holds_grants: false,
    other_databases: [],
    ...fields,
  };
}

export function securedTable(name: string, fields: Partial<SecuredTable> = {}): SecuredTable {
  return { name, kind: "table", sequences: [], ...fields };
}

export function accessOf(fields: Partial<DatabaseAccess>): DatabaseAccess {
  return {
    server: "postgres",
    current_role: "postgres",
    roles: [],
    memberships: [],
    tables: [],
    schemas: [],
    table_grants: [],
    wide_grants: [],
    notes: [],
    ...fields,
  };
}

/** bob → analysts → readers, who read `orders`; `app` owns the tables and
 *  `dba` the schemas. Only `dba` enters the `audit` schema. */
export const postgresAccess: DatabaseAccess = accessOf({
  roles: [
    role("", { name: "PUBLIC", kind: "everyone", can_login: false }),
    role("postgres", { is_admin: true }),
    role("app"),
    role("dba"),
    role("bob"),
    role("analysts", { kind: "role", can_login: false }),
    role("readers", { kind: "role", can_login: false }),
    role("pg_read_all_data", { kind: "role", can_login: false, is_system: true }),
  ],
  memberships: [
    { role: "analysts", member: "bob", is_automatic: true },
    { role: "readers", member: "analysts", is_automatic: true },
  ],
  tables: [
    securedTable("orders", {
      owner: "app",
      schema: "public",
      sequences: [{ name: "orders_id_seq", owner: "app", users: ["app"] }],
    }),
    securedTable("rates", { owner: "app", schema: "public" }),
    securedTable("audit.log", { owner: "app", schema: "audit" }),
  ],
  schemas: [
    { name: "public", owner: "dba", users: ["dba", ""] },
    { name: "audit", owner: "dba", users: ["dba"] },
  ],
  table_grants: [
    { role: "readers", table: "orders", privilege: "SELECT", is_grantable: false, grantor: "app" },
    { role: "bob", table: "orders", privilege: "UPDATE", columns: ["status"], is_grantable: false, grantor: "app" },
    { role: "", table: "rates", privilege: "SELECT", is_grantable: false, grantor: "app" },
  ],
});

/** Two accounts named bob, from two hosts; only one reads the database. */
export const mysqlAccess: DatabaseAccess = accessOf({
  server: "mysql",
  current_role: "root@localhost",
  roles: [
    role("root@localhost", { name: "root", host: "localhost", is_admin: true }),
    role("bob@%", { name: "bob", host: "%" }),
    role("bob@10.%", { name: "bob", host: "10.%" }),
    role("readers@%", { name: "readers", host: "%", kind: "role", can_login: false }),
  ],
  tables: [securedTable("orders"), securedTable("rates")],
  table_grants: [
    { role: "bob@10.%", table: "rates", privilege: "SELECT", is_grantable: false },
    { role: "bob@10.%", table: "rates", privilege: "UPDATE", columns: ["eur", "usd"], is_grantable: false },
  ],
  wide_grants: [
    { role: "bob@%", level: "database", privilege: "SELECT", is_grantable: false },
    { role: "root@localhost", level: "server", privilege: "SELECT", is_grantable: true },
    { role: "root@localhost", level: "server", privilege: "DROP", is_grantable: true },
  ],
});
