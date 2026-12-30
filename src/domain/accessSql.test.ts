import { describe, expect, it } from "vitest";
import { mysqlAccess, postgresAccess, role } from "../test/access";
import type { DatabaseAccess } from "../types";
import { indexAccess } from "./access";
import {
  createRoleSql,
  dropRoleSql,
  membershipSql,
  privilegeChangesSql,
  roleDropRefusal,
  roleSql,
  type PrivilegeChange,
} from "./accessSql";

const grant = (roleId: string, table: string, privilege: string): PrivilegeChange => ({ roleId, table, privilege, isGranted: true });
const revoke = (roleId: string, table: string, privilege: string): PrivilegeChange => ({ roleId, table, privilege, isGranted: false });
const sqlLines = (access: DatabaseAccess, changes: PrivilegeChange[]) =>
  privilegeChangesSql(indexAccess(access), changes).sql.split("\n");

describe("privilegeChangesSql on PostgreSQL", () => {
  it("puts the tables that get the same privileges in one statement", () => {
    expect(sqlLines(postgresAccess, [
      grant("bob", "orders", "SELECT"),
      grant("bob", "orders", "DELETE"),
      grant("bob", "rates", "DELETE"),
      grant("bob", "rates", "SELECT"),
    ])).toEqual(['GRANT DELETE, SELECT ON "orders", "rates" TO "bob";']);
  });

  it("also opens the schema and the serial's sequence when the role lacks them", () => {
    expect(sqlLines(postgresAccess, [grant("bob", "audit.log", "SELECT"), grant("bob", "orders", "INSERT")])).toEqual([
      'GRANT USAGE ON SCHEMA "audit" TO "bob";',
      'GRANT USAGE ON SEQUENCE "orders_id_seq" TO "bob";',
      'GRANT SELECT ON "audit"."log" TO "bob";',
      'GRANT INSERT ON "orders" TO "bob";',
    ]);
  });

  it("writes PUBLIC as the keyword it is", () => {
    expect(sqlLines(postgresAccess, [revoke("", "rates", "SELECT")])).toEqual(['REVOKE SELECT ON "rates" FROM PUBLIC;']);
  });

  it("acts as the role that made a grant to take it back", () => {
    const access = {
      ...postgresAccess,
      table_grants: [{ role: "bob", table: "orders", privilege: "SELECT", is_grantable: false, grantor: "dba" }],
    };
    expect(sqlLines(access, [revoke("bob", "orders", "SELECT")])).toEqual([
      "-- granted by dba, who alone can take it back",
      'SET ROLE "dba";',
      'REVOKE SELECT ON "orders" FROM "bob";',
      "RESET ROLE;",
    ]);
  });

  it("also takes a right back from those it was passed on to", () => {
    const table_grants = [
      { role: "bob", table: "orders", privilege: "SELECT", is_grantable: true, grantor: "app" },
      { role: "analysts", table: "orders", privilege: "SELECT", is_grantable: true, grantor: "bob" },
      { role: "readers", table: "orders", privilege: "SELECT", is_grantable: false, grantor: "analysts" },
      { role: "bob", table: "orders", privilege: "DELETE", is_grantable: true, grantor: "app" },
    ];
    const revokes = [revoke("bob", "orders", "SELECT"), revoke("bob", "orders", "DELETE")];
    expect(sqlLines({ ...postgresAccess, table_grants }, revokes)).toEqual([
      'REVOKE DELETE ON "orders" FROM "bob";',
      "-- CASCADE: also takes it back from those bob passed it on to (analysts, readers)",
      'REVOKE SELECT ON "orders" FROM "bob" CASCADE;',
    ]);
  });

  it("leaves to the CASCADE what goes with it, whatever the order of the changes", () => {
    const table_grants = [
      { role: "bob", table: "orders", privilege: "SELECT", is_grantable: true, grantor: "app" },
      { role: "analysts", table: "orders", privilege: "SELECT", is_grantable: false, grantor: "bob" },
    ];
    const revokes = [revoke("bob", "orders", "SELECT"), revoke("analysts", "orders", "SELECT")];
    const access = { ...postgresAccess, table_grants };
    const expected = [
      "-- CASCADE: also takes it back from those bob passed it on to (analysts)",
      'REVOKE SELECT ON "orders" FROM "bob" CASCADE;',
    ];
    expect(sqlLines(access, revokes)).toEqual(expected);
    expect(sqlLines(access, [...revokes].reverse())).toEqual(expected);
  });

  it("names the role in the title, or counts them", () => {
    const titleOf = (changes: PrivilegeChange[]) => privilegeChangesSql(indexAccess(postgresAccess), changes).title;
    expect(titleOf([grant("bob", "orders", "SELECT")])).toBe("Access of bob");
    expect(titleOf([grant("bob", "orders", "SELECT"), grant("readers", "rates", "SELECT")])).toBe("Access of 2 roles");
  });
});

describe("privilegeChangesSql on MySQL", () => {
  it("writes one statement per table, for the right host", () => {
    expect(sqlLines(mysqlAccess, [grant("bob@10.%", "orders", "SELECT"), grant("bob@10.%", "rates", "SELECT")])).toEqual([
      "GRANT SELECT ON `orders` TO 'bob'@'10.%';",
      "GRANT SELECT ON `rates` TO 'bob'@'10.%';",
    ]);
  });

  it("takes back column grants column by column", () => {
    expect(sqlLines(mysqlAccess, [revoke("bob@10.%", "rates", "SELECT"), revoke("bob@10.%", "rates", "UPDATE")])).toEqual([
      "REVOKE SELECT ON `rates` FROM 'bob'@'10.%';",
      "REVOKE UPDATE (`eur`, `usd`) ON `rates` FROM 'bob'@'10.%';",
    ]);
  });
});

describe("MySQL's grant option", () => {
  const table_grants = ["SELECT", "INSERT"].map((privilege) => ({
    role: "bob@%",
    table: "orders",
    privilege,
    is_grantable: true,
  }));
  const access = { ...mysqlAccess, table_grants };
  const optionLine = "REVOKE GRANT OPTION ON `orders` FROM 'bob'@'%';";

  it("goes with the last privilege on the table", () => {
    expect(sqlLines(access, [revoke("bob@%", "orders", "SELECT"), revoke("bob@%", "orders", "INSERT")])).toContain(optionLine);
  });

  it("stays while the account keeps or gets another one", () => {
    expect(sqlLines(access, [revoke("bob@%", "orders", "SELECT")])).not.toContain(optionLine);
    expect(
      sqlLines(access, [
        revoke("bob@%", "orders", "SELECT"),
        revoke("bob@%", "orders", "INSERT"),
        grant("bob@%", "orders", "DELETE"),
      ]),
    ).not.toContain(optionLine);
  });
});

describe("roleSql", () => {
  it("escapes names", () => {
    expect(roleSql(role('we"ird'), "postgres")).toBe('"we""ird"');
    expect(roleSql(role("o'neil@%", { name: "o'neil\\", host: "%" }), "mysql")).toBe("'o''neil\\\\'@'%'");
    expect(roleSql(role("readers@", { name: "readers", host: "", kind: "role" }), "mariadb")).toBe("'readers'");
  });
});

describe("creating and dropping roles", () => {
  it("never leaves a new MySQL account open without a password", () => {
    const { sql } = createRoleSql({ name: "bob", host: "", canLogin: true }, "mariadb");
    expect(sql).toContain("CREATE USER 'bob'@'%' ACCOUNT LOCK;");
  });

  it("creates a plain role where nobody logs in", () => {
    expect(createRoleSql({ name: "readers", host: "%", canLogin: false }, "mysql").sql).toBe("CREATE ROLE 'readers';");
    expect(createRoleSql({ name: " readers ", host: "", canLogin: false }, "postgres").sql).toBe('CREATE ROLE "readers";');
  });

  it("hands over what a PostgreSQL role owns before dropping it", () => {
    const owner = role("old", { owns_objects: true });
    const statements = dropRoleSql(indexAccess(postgresAccess), owner)!.sql.split("\n").filter((line) => !line.startsWith("--"));
    expect(statements).toEqual(['REASSIGN OWNED BY "old" TO CURRENT_USER;', 'DROP OWNED BY "old";', 'DROP ROLE "old";']);
    expect(dropRoleSql(indexAccess(postgresAccess), role("bare"))!.sql).toBe('DROP ROLE "bare";');
  });

  it("joins the role first when the connected one is not a superuser", () => {
    const old = role("old", { holds_grants: true });
    const access = { ...postgresAccess, current_role: "dba", roles: [...postgresAccess.roles, old] };
    const statements = dropRoleSql(indexAccess(access), old)!.sql.split("\n").filter((line) => !line.startsWith("--"));
    expect(statements).toEqual(['GRANT "old" TO CURRENT_USER;', 'DROP OWNED BY "old";', 'DROP ROLE "old";']);
    const memberships = [{ role: "old", member: "dba", is_automatic: true }];
    expect(dropRoleSql(indexAccess({ ...access, memberships }), old)!.sql).not.toContain("CURRENT_USER");
  });

  it("takes back what others than the owner granted, which DROP OWNED leaves", () => {
    const table_grants = [{ role: "bob", table: "orders", privilege: "SELECT", is_grantable: false, grantor: "dba" }];
    const { sql } = dropRoleSql(indexAccess({ ...postgresAccess, table_grants }), role("bob", { holds_grants: true }))!;
    expect(sql).toContain('SET ROLE "dba";\nREVOKE SELECT ON "orders" FROM "bob";\nRESET ROLE;');
  });

  it("says which other databases still use the role", () => {
    const { sql } = dropRoleSql(indexAccess(postgresAccess), role("top", { other_databases: ["billing"] }))!;
    expect(sql).toContain("also used in: billing.");
    expect(sql.endsWith('DROP ROLE "top";')).toBe(true);
  });

  it("refuses to drop PUBLIC, a server's role or the connected one", () => {
    const index = indexAccess(postgresAccess);
    const refusalOf = (id: string) => roleDropRefusal(index, index.rolesById.get(id)!);
    expect([refusalOf(""), refusalOf("pg_read_all_data"), refusalOf("postgres")].every(Boolean)).toBe(true);
    expect(refusalOf("bob")).toBeNull();
  });
});

describe("membershipSql", () => {
  it("activates a MySQL role at login, with those already active", () => {
    const writers = role("writers@%", { name: "writers", host: "%", kind: "role" });
    const access = {
      ...mysqlAccess,
      roles: [...mysqlAccess.roles, writers],
      memberships: [{ role: "writers@%", member: "bob@%", is_automatic: true }],
    };
    const index = indexAccess(access);
    const [readers, bob] = [index.rolesById.get("readers@%")!, index.rolesById.get("bob@%")!];
    expect(membershipSql(index, readers, bob, true).sql).toBe(
      "GRANT 'readers'@'%' TO 'bob'@'%';\nSET DEFAULT ROLE 'writers'@'%', 'readers'@'%' TO 'bob'@'%';",
    );
    expect(membershipSql(index, readers, bob, false).sql).toBe("REVOKE 'readers'@'%' FROM 'bob'@'%';");
  });

  it("does not replace MariaDB's one default role on its own", () => {
    const mariadbRole = (name: string) => role(`${name}@`, { name, host: "", kind: "role" });
    const [readers, writers] = [mariadbRole("readers"), mariadbRole("writers")];
    const index = indexAccess({
      ...mysqlAccess,
      server: "mariadb",
      roles: [...mysqlAccess.roles, readers, writers],
      memberships: [{ role: "writers@", member: "bob@%", is_automatic: true }],
    });
    const { sql } = membershipSql(index, readers, index.rolesById.get("bob@%")!, true);
    expect(sql).toContain("-- SET DEFAULT ROLE 'readers' FOR 'bob'@'%';");
  });
});
