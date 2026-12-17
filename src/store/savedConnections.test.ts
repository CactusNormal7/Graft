import { describe, expect, it } from "vitest";
import type { ServerConnection } from "../domain/connections";
import { withSavedConnection, withoutSavedConnection } from "./savedConnections";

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

  it("keeps a separate entry per user", () => {
    const saved = withSavedConnection(withSavedConnection([], appDatabase), { ...appDatabase, user: "admin" });
    expect(saved).toHaveLength(2);
  });

  it("forgets an entry", () => {
    const saved = withSavedConnection([], appDatabase);
    expect(withoutSavedConnection(saved, saved[0].id)).toEqual([]);
  });
});
