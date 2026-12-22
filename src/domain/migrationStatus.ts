/**
 * Whether a migration block has been applied, and to which database: so the
 * canvas shows at a glance which migrations are done, which are still to run,
 * and which were edited after they ran.
 *
 * Graft records this in the project file when a migration block runs in full
 * without error. It is the project's memory, not the database's: a migration
 * applied by another tool shows as pending until marked applied by hand.
 *
 * Pure module: no React, no store, no Tauri.
 */

/** Saved on the migration block when it last ran in full without error. */
export interface MigrationApplication {
  /** ISO timestamp of the run. */
  appliedAt: string;
  /** Label of the database it ran on (see describeConnection). */
  target: string;
  /** Fingerprint of the SQL that ran, to notice later edits. */
  sqlFingerprint: string;
}

export type MigrationState = "pending" | "applied" | "edited" | "appliedElsewhere";

export const MIGRATION_STATE_LABEL: Record<MigrationState, string> = {
  pending: "Pending",
  applied: "Applied",
  edited: "Edited since applied",
  appliedElsewhere: "Applied elsewhere",
};

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const HEX_RADIX = 16;

/**
 * A short fingerprint of the SQL, blind to whitespace: reformatting a
 * migration does not make it "edited", changing a word does.
 * FNV-1a: not cryptographic, only meant to notice an edit.
 */
export function fingerprintSql(sql: string): string {
  const normalized = sql.trim().replace(/\s+/g, " ");
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < normalized.length; index++) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(HEX_RADIX);
}

export function recordApplication(sql: string, target: string, appliedAt: Date): MigrationApplication {
  return { appliedAt: appliedAt.toISOString(), target, sqlFingerprint: fingerprintSql(sql) };
}

/** Where the migration stands for the project's current database. */
export function migrationState(
  application: MigrationApplication | undefined,
  sql: string,
  currentTarget: string,
): MigrationState {
  if (!application) return "pending";
  if (application.target !== currentTarget) return "appliedElsewhere";
  return application.sqlFingerprint === fingerprintSql(sql) ? "applied" : "edited";
}

/** Still to run on the current database: never applied there, or edited since. */
export function isMigrationOutstanding(state: MigrationState): boolean {
  return state !== "applied";
}
