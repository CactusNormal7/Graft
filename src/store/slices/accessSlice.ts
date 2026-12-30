/**
 * Who may do what on the explored database: reading it, the window that
 * shows it, and setting an account's password. Every other change goes
 * through a block the user runs (see domain/accessSql).
 */
import { readAccess, savePassword, setRolePassword } from "../../database";
import { describeTarget, isServerConnection, type DbConnection } from "../../domain/connections";
import { roleLabel } from "../../domain/access";
import { confirmDialog } from "../../native";
import type { DatabaseAccess, RoleInfo } from "../../types";
import type { GraftState, SliceCreator } from "../graftState";
import { activeConnection } from "../projectSnapshot";
import { isProductionConnection } from "../savedConnections";

/** What the access window is open on: a role, or a table. */
export interface AccessSubject {
  kind: "role" | "table";
  id: string;
}

/** The last answer, kept with the connection it is about: it says nothing
 *  of another database. */
interface AccessReading {
  connection: DbConnection;
  access: DatabaseAccess | null;
  error: string | null;
}

export interface AccessSlice {
  accessReading: AccessReading | null;
  /** Read again who may do what. A failure is kept for the explorer to show:
   *  the rest of the project works without it. */
  refreshAccess: () => Promise<void>;

  isAccessOpen: boolean;
  accessSubject: AccessSubject | null;
  /** Open the access window, on the connected role by default. */
  openAccess: (subject?: AccessSubject) => void;
  closeAccess: () => void;

  /** Set an account's password, asking first on a production server.
   *  Resolves to whether it changed. The password is kept nowhere, except in
   *  the keychain when it is the one Graft connects with. */
  changeRolePassword: (role: RoleInfo, newPassword: string) => Promise<boolean>;
}

/** The explored database's roles and privileges, once read; null without
 *  any (SQLite), or while they are unknown. */
export function activeAccess(state: GraftState): DatabaseAccess | null {
  return currentReading(state)?.access ?? null;
}

export function activeAccessError(state: GraftState): string | null {
  return currentReading(state)?.error ?? null;
}

function currentReading(state: GraftState): AccessReading | null {
  const reading = state.accessReading;
  return reading && reading.connection === activeConnection(state) ? reading : null;
}

export const createAccessSlice: SliceCreator<AccessSlice> = (set, get) => ({
  accessReading: null,

  refreshAccess: async () => {
    const connection = activeConnection(get());
    if (!isServerConnection(connection)) return;
    let reading: AccessReading;
    try {
      reading = { connection, access: await readAccess(connection), error: null };
    } catch (error) {
      reading = { connection, access: null, error: String(error) };
    }
    // Another database may be explored by now.
    if (activeConnection(get()) === connection) set({ accessReading: reading });
  },

  isAccessOpen: false,
  accessSubject: null,
  openAccess: (subject) => {
    const access = activeAccess(get());
    const connectedRole = access ? { kind: "role" as const, id: access.current_role } : null;
    set({ isAccessOpen: true, accessSubject: subject ?? connectedRole });
    void get().refreshAccess();
  },
  closeAccess: () => set({ isAccessOpen: false }),

  changeRolePassword: async (role, newPassword) => {
    const connection = activeConnection(get());
    if (!isServerConnection(connection)) return false;
    if (isProductionConnection(get().savedConnections, connection)) {
      const isConfirmed = await confirmDialog(
        "Change production?",
        `This changes the password of ${roleLabel(role)} on ${describeTarget(connection)}, marked as production.`,
        "Change password",
      );
      if (!isConfirmed) return false;
    }
    try {
      await setRolePassword(connection, role, newPassword);
    } catch (error) {
      get().notify("error", `Could not set the password of ${roleLabel(role)}.`, String(error));
      return false;
    }
    get().notify("success", `Password of ${roleLabel(role)} set.`);
    const isOwnPassword = role.id === activeAccess(get())?.current_role;
    if (isOwnPassword && connection.credentialId) {
      try {
        await savePassword(connection.credentialId, newPassword);
      } catch (error) {
        get().notify("error", "The keychain still holds your old password: type the new one in the project settings.", String(error));
      }
    }
    await get().refreshAccess();
    return true;
  },
});
