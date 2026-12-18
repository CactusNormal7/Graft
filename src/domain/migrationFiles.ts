/**
 * The migration blocks of a page as numbered `.sql` files, in the order the
 * page runs them: `001_create_users.sql`, `002_add_orders.sql`… ready for a
 * repository or a migration tool that applies files in name order.
 *
 * Pure module: no React, no store, no Tauri.
 */

export interface MigrationSource {
  title: string;
  sql: string;
}

export interface MigrationFile {
  name: string;
  contents: string;
}

const NUMBER_WIDTH = 3;
const MAX_SLUG_LENGTH = 60;
const FALLBACK_SLUG = "migration";

/** `Create users (v2)` → `create_users_v2`: lowercase ASCII words joined by `_`. */
export function migrationSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/_+$/, "");
  return slug || FALLBACK_SLUG;
}

export function migrationFiles(migrations: MigrationSource[]): MigrationFile[] {
  const width = Math.max(NUMBER_WIDTH, String(migrations.length).length);
  return migrations.map((migration, index) => ({
    name: `${String(index + 1).padStart(width, "0")}_${migrationSlug(migration.title)}.sql`,
    contents: `-- ${migration.title}\n${migration.sql.trim()}\n`,
  }));
}
