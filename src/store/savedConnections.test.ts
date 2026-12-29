import { describe, expect, it } from "vitest";
import type { ServerConnection } from "../domain/connections";
import {
  comparableSavedConnections,
  findSavedConnection,
  isProductionConnection,
  productionServers,
  withSavedConnection,
  withProductionFlag,
  withProductionServers,
  withSavedConnectionName,
  withoutSavedConnection,
} from "./savedConnections";

const appDatabase: ServerConnection = {
  engine: "postgres",
  host: "db.internal",
  port: 5432,
  database: "app",
  user: "me",
  sslMode: "prefer",
};
const reportingDatabase: ServerConnection = { ...appDatabase, database: "reporting" };

describe("saved connections", () => {
  it("puts the last used connection first", () => {
    const saved = withSavedConnection(withSavedConnection([], appDatabase), reportingDatabase);
    expect(saved.map((entry) => entry.connection.database)).toEqual(["reporting", "app"]);
  });

  it("updates the entry of the same server, database and user instead of duplicating it", () => {
    const first = withSavedConnection([], appDatabase);
    const updated = withSavedConnection(first, { ...appDatabase, host: "DB.internal", credentialId: "graft-1" });
    expect(updated).toHaveLength(1);
    expect(updated[0].id).toBe(first[0].id);
    expect(updated[0].connection.credentialId).toBe("graft-1");
  });

  it("never drops a production mark, however old or lost by this list", () => {
    let saved = withSavedConnection([], appDatabase);
    saved = withProductionFlag(saved, saved[0].id, true);
    for (let port = 1; port <= 30; port++) saved = withSavedConnection(saved, { ...reportingDatabase, port });
    expect(saved).toHaveLength(21);
    expect(productionServers(saved)).toEqual([appDatabase]);

    const restored = withProductionServers(withSavedConnection([], reportingDatabase), [
      { ...reportingDatabase, host: "DB.internal" },
      appDatabase,
    ]);
    expect(restored.map((entry) => entry.isProduction)).toEqual([true, true]);
  });

  it("keeps a separate entry per user", () => {
    const saved = withSavedConnection(withSavedConnection([], appDatabase), { ...appDatabase, user: "admin" });
    expect(saved).toHaveLength(2);
  });

  it("forgets an entry", () => {
    const saved = withSavedConnection([], appDatabase);
    expect(withoutSavedConnection(saved, saved[0].id)).toEqual([]);
  });

  it("names an entry and keeps the name when the connection is used again", () => {
    const saved = withSavedConnection([], appDatabase);
    const named = withSavedConnectionName(saved, saved[0].id, "  Production ");
    expect(named[0].name).toBe("Production");
    expect(withSavedConnection(named, appDatabase)[0].name).toBe("Production");
  });

  it("removes the name when it is cleared", () => {
    const saved = withSavedConnection([], appDatabase);
    const named = withSavedConnectionName(saved, saved[0].id, "Production");
    expect(withSavedConnectionName(named, saved[0].id, " ")[0].name).toBeUndefined();
  });

  it("finds the entry of a connection regardless of host case", () => {
    const saved = withSavedConnection([], appDatabase);
    expect(findSavedConnection(saved, { ...appDatabase, host: "DB.INTERNAL" })?.id).toBe(saved[0].id);
    expect(findSavedConnection(saved, reportingDatabase)).toBeUndefined();
  });

  it("knows which connections the user marked as production", () => {
    const saved = withSavedConnection([], appDatabase);
    const marked = withProductionFlag(saved, saved[0].id, true);
    expect(isProductionConnection(marked, appDatabase)).toBe(true);
    expect(isProductionConnection(marked, reportingDatabase)).toBe(false);
    expect(isProductionConnection(withProductionFlag(marked, saved[0].id, false), appDatabase)).toBe(false);
  });

  it("offers the other databases of the same engine for a schema comparison", () => {
    const mysqlDatabase: ServerConnection = { ...appDatabase, engine: "mysql", port: 3306 };
    const saved = [appDatabase, reportingDatabase, mysqlDatabase].reduce(withSavedConnection, []);
    const comparable = comparableSavedConnections(saved, appDatabase);
    expect(comparable.map((entry) => entry.connection.database)).toEqual(["reporting"]);
    expect(comparableSavedConnections(saved, { engine: "sqlite", path: "/tmp/app.db" })).toEqual([]);
  });
});
