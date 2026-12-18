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

/** Rollback halves of a migration tool's pairs (`003_x.down.sql`), not migrations to run. */
const ROLLBACK_FILE = /\.down\.sql$/i;
/** Version prefixes of common migration tools: `001_`, `20240101120000_`, Flyway's `V1_2__`. */
const VERSION_PREFIX = /^(?:v\d+(?:[._]\d+)*__|\d+[_-]+)/i;
const SQL_SUFFIX = /(?:\.up)?\.sql$/i;

/** `002_add_orders.up.sql` → `Add orders`; the file name when nothing is left. */
function titleFromFileName(name: string): string {
  const words = name.replace(SQL_SUFFIX, "").replace(VERSION_PREFIX, "").replace(/[_-]+/g, " ").trim();
  if (!words) return name;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The file's `-- title` first line when it names the same migration as the
 *  file (a file this module wrote): it keeps the title's exact spelling. */
function headerTitle(file: MigrationFile): string | null {
  const firstLine = file.contents.split("\n", 1)[0].trim();
  if (!firstLine.startsWith("-- ")) return null;
  const title = firstLine.slice(3).trim();
  return migrationSlug(title) === migrationSlug(titleFromFileName(file.name)) ? title : null;
}

/**
 * A migrations folder's files back as migrations, in the order a migration
 * tool applies them (name order, numbers compared as numbers). Rollback files
 * and empty files are left out.
 */
export function migrationsFromFiles(files: MigrationFile[]): MigrationSource[] {
  return files
    .filter((file) => !ROLLBACK_FILE.test(file.name) && file.contents.trim() !== "")
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((file) => {
      const title = headerTitle(file);
      if (title === null) return { title: titleFromFileName(file.name), sql: file.contents.trim() };
      const sqlAfterHeader = file.contents.slice(file.contents.indexOf("\n") + 1);
      return { title, sql: sqlAfterHeader.trim() };
    });
}
