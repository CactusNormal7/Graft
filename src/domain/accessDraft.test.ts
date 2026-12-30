import { describe, expect, it } from "vitest";
import { postgresAccess } from "../test/access";
import { indexAccess } from "./access";
import { EMPTY_DRAFT, cellState, draftWarnings, toggleCell, toggleCells, withoutSettledChanges } from "./accessDraft";

const index = indexAccess(postgresAccess);
const cell = (roleId: string, table: string, privilege: string) => ({ roleId, table, privilege });
const changesOf = (draft: ReturnType<typeof toggleCell>) =>
  [...draft.values()].map((change) => `${change.isGranted ? "+" : "-"}${change.roleId}.${change.table}.${change.privilege}`);

describe("toggleCell", () => {
  it("grants, then forgets the change", () => {
    const granted = toggleCell(index, EMPTY_DRAFT, cell("bob", "rates", "DELETE"));
    expect(changesOf(granted)).toEqual(["+bob.rates.DELETE"]);
    expect(cellState(index, granted, cell("bob", "rates", "DELETE")).level).toBe("full");
    expect(toggleCell(index, granted, cell("bob", "rates", "DELETE")).size).toBe(0);
  });

  it("takes back a direct grant, not an inherited one", () => {
    expect(changesOf(toggleCell(index, EMPTY_DRAFT, cell("readers", "orders", "SELECT")))).toEqual(["-readers.orders.SELECT"]);
    expect(toggleCell(index, EMPTY_DRAFT, cell("bob", "orders", "SELECT"))).toBe(EMPTY_DRAFT);
  });

  it("goes from some columns to the table, to nothing, and back", () => {
    const onColumns = cell("bob", "orders", "UPDATE");
    const granted = toggleCell(index, EMPTY_DRAFT, onColumns);
    expect(changesOf(granted)).toEqual(["+bob.orders.UPDATE"]);
    const revoked = toggleCell(index, granted, onColumns);
    expect(changesOf(revoked)).toEqual(["-bob.orders.UPDATE"]);
    expect(toggleCell(index, revoked, onColumns).size).toBe(0);
  });

  it("can't grant what PostgreSQL ties to ownership", () => {
    expect(cellState(index, EMPTY_DRAFT, cell("bob", "orders", "DROP")).next).toBeNull();
  });
});

describe("toggleCells", () => {
  const selects = ["orders", "rates"].map((table) => cell("readers", table, "SELECT"));

  it("completes what is missing, then takes everything back", () => {
    const deletes = ["orders", "rates"].map((table) => cell("readers", table, "DELETE"));
    const granted = toggleCells(index, EMPTY_DRAFT, deletes);
    expect(changesOf(granted)).toEqual(["+readers.orders.DELETE", "+readers.rates.DELETE"]);
    expect(toggleCells(index, granted, deletes).size).toBe(0);
    // rates is readable through PUBLIC: only the direct grant can go.
    expect(changesOf(toggleCells(index, EMPTY_DRAFT, selects))).toEqual(["-readers.orders.SELECT"]);
  });
});

describe("draftWarnings", () => {
  it("tells when a right taken back stays another way", () => {
    const table_grants = [
      ...postgresAccess.table_grants,
      { role: "bob", table: "orders", privilege: "SELECT", is_grantable: false, grantor: "app" },
    ];
    const both = indexAccess({ ...postgresAccess, table_grants });
    const draft = toggleCell(both, EMPTY_DRAFT, cell("bob", "orders", "SELECT"));
    expect(cellState(both, draft, cell("bob", "orders", "SELECT")).level).toBe("full");
    expect(draftWarnings(both, draft)).toHaveLength(1);
  });

  it("does not count a source the draft takes back too", () => {
    const table_grants = ["readers", "bob"].map((role) => ({
      role,
      table: "orders",
      privilege: "SELECT",
      is_grantable: false,
      grantor: "app",
    }));
    const both = indexAccess({ ...postgresAccess, table_grants });
    const fromBob = toggleCell(both, EMPTY_DRAFT, cell("bob", "orders", "SELECT"));
    expect(draftWarnings(both, fromBob)).toHaveLength(1);
    expect(draftWarnings(both, toggleCell(both, fromBob, cell("readers", "orders", "SELECT")))).toEqual([]);
  });

  it("names those who lose a right with the role that passed it on", () => {
    const table_grants = [
      { role: "bob", table: "orders", privilege: "SELECT", is_grantable: true, grantor: "app" },
      { role: "analysts", table: "orders", privilege: "SELECT", is_grantable: false, grantor: "bob" },
    ];
    const access = indexAccess({ ...postgresAccess, memberships: [], table_grants });
    const draft = toggleCell(access, EMPTY_DRAFT, cell("bob", "orders", "SELECT"));
    expect(draftWarnings(access, draft)).toEqual([expect.stringContaining("passed on to: analysts.")]);
  });

  it("tells when the connected account may not grant", () => {
    const asBob = indexAccess({ ...postgresAccess, current_role: "bob" });
    const draft = toggleCell(asBob, EMPTY_DRAFT, cell("readers", "rates", "DELETE"));
    expect(draftWarnings(asBob, draft)[0]).toContain("bob may not");
    expect(draftWarnings(index, draft)).toEqual([]);
  });
});

describe("withoutSettledChanges", () => {
  it("drops a change the database already has", () => {
    const draft = toggleCell(index, EMPTY_DRAFT, cell("bob", "rates", "DELETE"));
    const table_grants = [{ role: "bob", table: "rates", privilege: "DELETE", is_grantable: false, grantor: "app" }];
    expect(withoutSettledChanges(indexAccess({ ...postgresAccess, table_grants }), draft).size).toBe(0);
    expect(withoutSettledChanges(index, draft)).toBe(draft);
  });
});
