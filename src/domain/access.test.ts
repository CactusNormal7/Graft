import { describe, expect, it } from "vitest";
import type { DatabaseAccess, RoleInfo } from "../types";
import {
  canCurrentRoleGrant,
  closedSchema,
  describeSource,
  indexAccess,
  privilegeLevel,
  privilegeSources,
} from "./access";
import { accessOf, mysqlAccess, postgresAccess, role, securedTable } from "../test/access";

function levelOf(access: DatabaseAccess, roleId: string, table: string, privilege: string) {
  return privilegeLevel(privilegeSources(indexAccess(access), roleId, table, privilege));
}

function reasonsOf(access: DatabaseAccess, roleId: string, table: string, privilege: string) {
  const index = indexAccess(access);
  return privilegeSources(index, roleId, table, privilege).map((source) => describeSource(index, source));
}

describe("privilegeSources", () => {
  it("follows memberships and names the roles in between", () => {
    expect(levelOf(postgresAccess, "bob", "orders", "SELECT")).toBe("full");
    expect(reasonsOf(postgresAccess, "bob", "orders", "SELECT")).toEqual([
      "through analysts → readers: granted on this table",
    ]);
    expect(levelOf(postgresAccess, "bob", "orders", "INSERT")).toBe("none");
  });

  it("tells a grant on some columns from one on the table", () => {
    expect(levelOf(postgresAccess, "bob", "orders", "UPDATE")).toBe("columns");
    expect(reasonsOf(postgresAccess, "bob", "orders", "UPDATE")).toEqual(["granted on column status"]);
  });

  it("gives everyone what PUBLIC has", () => {
    expect(reasonsOf(postgresAccess, "bob", "rates", "SELECT")).toEqual(["through PUBLIC: granted on this table"]);
  });

  it("lets a superuser do everything, and the members of its role only by acting as it", () => {
    const access = accessOf({
      roles: [role("root", { is_admin: true }), role("eve")],
      memberships: [{ role: "root", member: "eve", is_automatic: true }],
      tables: [securedTable("orders", { owner: "app" })],
    });
    expect(levelOf(access, "root", "orders", "DELETE")).toBe("full");
    expect(levelOf(access, "eve", "orders", "DELETE")).toBe("onDemand");
  });

  it("ties dropping a PostgreSQL table to its owner and its schema's", () => {
    expect(reasonsOf(postgresAccess, "app", "orders", "DROP")).toEqual(["it owns the table"]);
    expect(reasonsOf(postgresAccess, "dba", "orders", "DROP")).toEqual(["it owns the schema"]);
    expect(levelOf(postgresAccess, "bob", "orders", "DROP")).toBe("none");
  });

  it("marks a role that waits for SET ROLE", () => {
    const memberships = [{ role: "readers", member: "bob", is_automatic: false }];
    const access = { ...postgresAccess, memberships };
    expect(levelOf(access, "bob", "orders", "SELECT")).toBe("onDemand");
    expect(reasonsOf(access, "bob", "orders", "SELECT")).toEqual([
      "through readers: granted on this table (only after SET ROLE)",
    ]);
  });

  it("prefers the path that applies on its own", () => {
    const memberships = [
      { role: "readers", member: "bob", is_automatic: false },
      { role: "analysts", member: "bob", is_automatic: true },
      { role: "readers", member: "analysts", is_automatic: true },
    ];
    expect(levelOf({ ...postgresAccess, memberships }, "bob", "orders", "SELECT")).toBe("full");
  });

  it("counts PostgreSQL's predefined roles", () => {
    const access = {
      ...postgresAccess,
      memberships: [{ role: "pg_read_all_data", member: "bob", is_automatic: true }],
    };
    expect(levelOf(access, "bob", "orders", "SELECT")).toBe("full");
    expect(closedSchema(indexAccess(access), "bob", securedTable("audit.log", { schema: "audit" }))).toBeNull();
  });

  it("counts MySQL grants on the database and the server", () => {
    expect(reasonsOf(mysqlAccess, "bob@%", "orders", "SELECT")).toEqual(["granted on the whole database"]);
    expect(reasonsOf(mysqlAccess, "root@localhost", "orders", "DROP")).toEqual(["granted on the whole server"]);
    // The same name from another host is another account.
    expect(levelOf(mysqlAccess, "bob@10.%", "orders", "SELECT")).toBe("none");
  });
});

describe("closedSchema", () => {
  const log = postgresAccess.tables.find((table) => table.name === "audit.log")!;

  it("finds the schema a role can't enter", () => {
    const index = indexAccess(postgresAccess);
    expect(closedSchema(index, "bob", log)?.name).toBe("audit");
    expect(closedSchema(index, "dba", log)).toBeNull();
    expect(closedSchema(index, "bob", postgresAccess.tables[0])).toBeNull();
  });
});

describe("canCurrentRoleGrant", () => {
  const orders = postgresAccess.tables[0];
  const connectedAs = (roleId: string) => indexAccess({ ...postgresAccess, current_role: roleId });

  it("needs to own the table, or to hold the privilege with its grant option", () => {
    expect(canCurrentRoleGrant(connectedAs("app"), orders, "SELECT")).toBe(true);
    expect(canCurrentRoleGrant(connectedAs("bob"), orders, "SELECT")).toBe(false);
  });

  it("reads MySQL's grant option at every level", () => {
    const { tables } = mysqlAccess;
    expect(canCurrentRoleGrant(indexAccess(mysqlAccess), tables[0], "SELECT")).toBe(true);
    const asBob = indexAccess({ ...mysqlAccess, current_role: "bob@%" });
    expect(canCurrentRoleGrant(asBob, tables[0], "SELECT")).toBe(false);
  });
});

describe("indexAccess", () => {
  it("survives a member pointing at a role it can't see", () => {
    const roles: RoleInfo[] = [role("bob")];
    const access = accessOf({ roles, memberships: [{ role: "gone", member: "bob", is_automatic: true }] });
    expect(privilegeSources(indexAccess(access), "bob", "orders", "SELECT")).toEqual([]);
  });
});
