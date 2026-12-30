// Core domain types for Graft.
import type { DbConnection, DbEngine } from "./domain/connections";
import type { ProjectDatabase } from "./domain/projectDatabases";
import type { SqlErrorRange } from "./domain/sqlErrorLocation";
import type { RunRecord } from "./domain/runHistory";
import type { MigrationApplication } from "./domain/migrationStatus";
import type { RunCondition } from "./domain/runConditions";
import type { ParameterValue } from "./domain/queryParameters";
import type { ClaudeRun } from "./domain/claudeRun";
import type { RowChanges } from "./domain/rowChanges";
import type { RowEditsByResultSet } from "./domain/rowEdits";

/** The differentiated SQL block kinds Graft targets (see roadmap v1.0). */
export type BlockType =
  | "query"
  | "migration"
  | "procedure"
  | "trigger"
  | "view"
  | "script";

/** Mirrors the Rust `QueryResult` returned by the `execute_sql` command. */
export interface QueryResult {
  columns: string[];
  /** Capped at the backend fetch limit — see `total_rows`/`truncated`. */
  rows: Array<Array<string | number | boolean | null>>;
  rows_affected: number;
  elapsed_ms: number;
  /** Total rows the query produced (may exceed `rows.length`). Optional so
   *  results saved by older versions still parse. */
  total_rows?: number;
  /** True when the backend capped the returned rows. */
  truncated?: boolean;
  /** `[row, column]` of the cells holding a label instead of their value
   *  (see domain/opaqueCells); absent without any. */
  opaque_cells?: [number, number][];
  /** Every statement of the script that returned rows, in order, when there
   *  are several (see domain/resultSets); the fields above show one of them. */
  statement_results?: ResultSet[];
  /** Index in `statement_results` of the result set shown above. */
  shown_statement_result?: number;
  /** The run that produced it, noted by the store. */
  source?: ResultSource;
}

/** What a result was read with: whether its rows can be written back, and
 *  where to, depends on it. */
export interface ResultSource {
  /** The SQL sent, favorites expanded. */
  sql: string;
  /** The project database it ran on; absent: the main one. */
  databaseId?: string;
  /** Where that database was then: the project may point it elsewhere since. */
  connection: DbConnection;
}

/** The rows one statement of a script returned. */
export interface ResultSet {
  columns: string[];
  rows: QueryResult["rows"];
  total_rows: number;
  truncated: boolean;
  opaque_cells?: [number, number][];
}

/** Character offsets in a block's SQL, `from` included, `to` excluded. */
export interface TextRange {
  from: number;
  to: number;
}

/** `queued`: waiting its turn in a chain run (Run chain / Run all). */
export type ExecStatus = "idle" | "queued" | "running" | "success" | "error";

/**
 * How the query result is rendered:
 *  - "table" : classic spreadsheet
 *  - "json"  : interactive JSON tree (fold/unfold like a JSON editor). When a
 *              parent→child join shape is detected, rows are re-nested into a
 *              relational document (parent object + child array); otherwise it's
 *              the flat array of `{ column: value }` row objects.
 *  - "chart" : plot the result — one X column, one or more Y series
 *  - "plan"  : a query plan (EXPLAIN) drawn as a tree
 *
 * (Legacy "records"/"nested" values in old files are normalized to "json".)
 */
export type ResultView = "table" | "json" | "chart" | "plan";

/** Map any stored value (incl. legacy "records"/"nested") to a valid view. */
export function normalizeResultView(v: unknown): ResultView {
  if (v === "table" || v === "chart" || v === "plan") return v;
  if (v == null) return "table";
  return "json";
}

/** Chart kinds available in the "chart" result view. */
export type ChartType = "bar" | "line" | "area" | "pie";

/** How the "chart" view plots a result. Persisted with the block. */
export interface ChartConfig {
  type: ChartType;
  /** Column used for the X axis (or slice labels for pie). */
  xCol: string;
  /** One or more numeric columns plotted as series (pie uses the first). */
  yCols: string[];
}

/**
 * Data carried by each SQL block node on the canvas. The index signature
 * satisfies React Flow v12's `Record<string, unknown>` node-data constraint.
 */
export interface SqlBlockData {
  title: string;
  blockType: BlockType;
  sql: string;
  status: ExecStatus;
  result: QueryResult | null;
  error: string | null;
  /** Where in `sql` the last error is, when the engine says so. */
  errorRange?: SqlErrorRange | null;
  /** Runs of this session, newest first (not saved in the file). */
  history?: RunRecord[];
  /** A result kept to compare the next runs with (not saved in the file). */
  baseline?: QueryResult;
  /** Changes waiting for review in the result's rows (not saved in the file). */
  rowEdits?: RowEditsByResultSet;
  /** Blocks written from changes made in a result's rows. */
  rowChanges?: RowChanges;
  /** Blocks recording SQL Claude ran: what came of it. Written by graft-mcp only. */
  claudeRun?: ClaudeRun;
  /** Migration blocks: when and where it last ran in full without error. */
  appliedMigration?: MigrationApplication;
  /** The added project database it runs on (see domain/projectDatabases); absent: the main one. */
  databaseId?: string;
  /** Values typed for the SQL's `:name` parameters (see domain/queryParameters), by name. */
  parameterValues?: Record<string, ParameterValue>;
  /** Normalized labels (see domain/blockTags) for the sidebar filter and the palette. */
  tags?: string[];
  resultView?: ResultView;
  /** Plot configuration for the "chart" result view. */
  chartConfig?: ChartConfig;
  /** When true, runBlock writes the result into a linked result block
   *  instead of embedding it in the source block's footer. */
  emitToBlock?: boolean;
  /** Id of the linked result block, if one has been spawned. */
  linkedResultId?: string | null;
  /** Collapsed to just the header (name + run button). */
  collapsed?: boolean;
  /** Height to restore when expanding again. */
  prevHeight?: number;
  /** Persisted block dimensions (set by NodeResizer). Height is optional so
   *  blocks can auto-grow until the user explicitly resizes vertically. */
  width?: number;
  height?: number;
  [key: string]: unknown;
}

/**
 * Data carried by a "result" node — a read-only companion block that
 * displays the last result of a source SQL block. Created on demand when
 * `SqlBlockData.emitToBlock` is true.
 */
export interface ResultBlockData {
  sourceId: string;
  sourceTitle: string;
  status: ExecStatus;
  result: QueryResult | null;
  error: string | null;
  /** Changes waiting for review in the result's rows (not saved in the file). */
  rowEdits?: RowEditsByResultSet;
  resultView?: ResultView;
  /** Plot configuration for the "chart" result view. */
  chartConfig?: ChartConfig;
  width?: number;
  height?: number;
  [key: string]: unknown;
}

/**
 * Data carried by a "group" node — a colored container placed behind blocks.
 * Blocks dropped inside become React Flow children (they move with the group).
 */
export interface GroupBlockData {
  title: string;
  /** Container color (hex); applied as border + translucent fill. */
  color: string;
  /** Persisted container dimensions (set by NodeResizer). */
  width?: number;
  height?: number;
  [key: string]: unknown;
}

/** Data carried by a "note" node: free text written beside the blocks
 *  (context, a checklist, why a migration exists). Never executed. */
export interface NoteBlockData {
  text: string;
  /** Persisted dimensions (set by NodeResizer). */
  width?: number;
  height?: number;
  [key: string]: unknown;
}

/** Data carried by a "table" node (schema diagram). Only the name is stored:
 *  columns and keys are read from the introspected schema. */
export interface TableNodeData {
  /** `TableInfo.name` of the table shown. */
  table: string;
  width?: number;
  [key: string]: unknown;
}

/** One column of a table/view, as introspected from the database. */
export interface ColumnInfo {
  name: string;
  data_type: string;
  notnull: boolean;
  pk: boolean;
  /** The database fills it itself (rowid alias, serial, AUTO_INCREMENT).
   *  Absent from schemas cached before v7. */
  generated?: boolean;
  /** Default value as SQL (`'eu'`, `0`, `now()`); absent without one, for
   *  generated columns, and in schemas cached before defaults were read. */
  default?: string;
  /** Its value can't be given: computed from other columns, or an identity
   *  the database insists on assigning (`GENERATED ALWAYS`). */
  computed?: boolean;
}

/** `column` in this table references `to_table(to_column)`. */
export interface ForeignKey {
  column: string;
  to_table: string;
  to_column: string;
}

/** An index; `columns` holds column names, or an expression as the engine
 *  prints it ("(expression)" when it does not). */
export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  /** Backs the primary key. */
  primary: boolean;
}

/** A table or view with the metadata the relation-aware features need. */
export interface TableInfo {
  /** The name to write in SQL: bare, or `schema.table` for a PostgreSQL
   *  relation outside the search_path. */
  name: string;
  /** PostgreSQL schema holding it; absent for SQLite and MySQL. */
  schema?: string;
  kind: string;
  /** A PostgreSQL materialized view (`kind` is "view"): stored rows, changed only by a refresh. */
  materialized?: boolean;
  columns: ColumnInfo[];
  foreign_keys: ForeignKey[];
  /** Absent from schemas cached before indexes were introspected. */
  indexes?: IndexInfo[];
  /** Absent from schemas cached before triggers were introspected. */
  triggers?: TriggerInfo[];
  /** The server's row-count estimate (PostgreSQL, MySQL); absent for views,
   *  never-analyzed tables and SQLite. */
  estimated_rows?: number;
  /** CHECK constraints as `CHECK (…)`; absent from older cached schemas,
   *  empty for SQLite. */
  checks?: string[];
  /** A view's `CREATE` statement; absent for tables, older cached schemas,
   *  and when the user may not read it. */
  definition?: string;
}

export interface TriggerInfo {
  name: string;
  /** "BEFORE", "AFTER" or "INSTEAD OF". */
  timing: string;
  /** "INSERT", "UPDATE", "DELETE" and/or "TRUNCATE". */
  events: string[];
  /** The `CREATE TRIGGER` statement. */
  definition: string;
}

/** A stored function or procedure (PostgreSQL, MySQL). */
export interface RoutineInfo {
  /** The name to write in SQL; `schema.name` outside the search_path. */
  name: string;
  schema?: string;
  kind: "function" | "procedure";
  /** Parameter list as the engine prints it. */
  arguments: string;
  /** The `CREATE` statement; empty when the user may not read it. */
  definition: string;
}

/** A PostgreSQL enum type (MySQL writes its enums in the column type). */
export interface EnumInfo {
  /** The name to write in SQL; `schema.name` outside the search_path. */
  name: string;
  schema: string;
  /** Labels in their declared order. */
  values: string[];
}

/** A PostgreSQL sequence, with the column that owns it (serial, identity) if any. */
export interface SequenceInfo {
  /** The name to write in SQL; `schema.name` outside the search_path. */
  name: string;
  schema: string;
  data_type: string;
  increment: number;
  /** `table.column` it feeds. */
  owned_by?: string;
}

/** What `introspect_schema` answers. */
export interface DatabaseIntrospection {
  tables: TableInfo[];
  routines: RoutineInfo[];
  /** Absent when the database has none. */
  enums?: EnumInfo[];
  /** Absent when the database has none (always for SQLite and MySQL). */
  sequences?: SequenceInfo[];
}

/**
 * The database structure, introspected once at project creation/open and
 * refreshed after DDL. Cached in the `.graft` file so relations are available
 * without re-deriving them from every query result.
 */
export type DbSchema = TableInfo[];

/** A saved "favorite" block: reusable SQL referenced as `{{name}}`. */
export interface Snippet {
  id: string;
  /** Reference name used in `{{name}}` placeholders. */
  name: string;
  sql: string;
  blockType: BlockType;
}

/** A serialized canvas node (any kind). */
export interface NotebookNode {
  id: string;
  /** Absent in v1 files (all nodes were sqlBlock). */
  type?: "sqlBlock" | "resultBlock" | "group" | "note" | "table";
  position: { x: number; y: number };
  /** Set on a block that lives inside a group container (v3+). */
  parentId?: string;
  data: SqlBlockData | ResultBlockData | GroupBlockData | NoteBlockData | TableNodeData;
}

/** A serialized link between two blocks. Dependency links are derived from
 *  the SQL and never saved, so only `flow` and `result` appear on disk. */
export interface NotebookEdge {
  id: string;
  source: string;
  target: string;
  /** v6+. Older files are migrated: an edge into a result block is a
   *  `result` link, any other edge becomes a `flow` link. */
  kind?: "flow" | "result";
  /** v6+: optional caption drawn on a flow link. */
  label?: string;
  /** Flow links: run the target only "ifRows" / "ifNoRows"; absent: always. */
  condition?: RunCondition;
}

/** A serialized page (v4+). */
export interface NotebookPage {
  id: string;
  name: string;
  nodes: NotebookNode[];
  edges: NotebookEdge[];
}

/** On-disk shape of a `.graft` notebook file (JSON, Git-diff-friendly). */
export interface NotebookFile {
  /** 1 → original. 2 → linked result blocks + `type` field.
   *  3 → group (container) nodes + `parentId`. 4 → multiple pages.
   *  5 → cached db schema + snippets. 6 → typed links (`kind`, `label`).
   *  7 → `connection` (SQLite file or PostgreSQL/MySQL server) replaces
   *  `dbType` + `dbPath`. 8 → `databases` added besides the main one, and a
   *  block's `databaseId`. Loader tolerates all versions (v1–v3 = a single
   *  implicit page). */
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  name: string;
  /** v7+: the project's database, without its password. */
  connection?: DbConnection | null;
  /** v8+: other databases blocks can run on, without their passwords. */
  databases?: ProjectDatabase[];
  /** v1–v6: always "sqlite" in practice. */
  dbType?: DbEngine;
  /** v1–v6: SQLite file of the project. */
  dbPath?: string | null;
  /** v5+: cached database structure, refreshed on DDL. */
  dbSchema?: DbSchema;
  /** v5+: saved favorite blocks, referenced as `{{name}}`. */
  snippets?: Snippet[];
  /** v1–v3: a single flat canvas. Absent in v4. */
  nodes?: NotebookNode[];
  edges?: NotebookEdge[];
  /** v4+: multiple named pages (Excel-like sheets). */
  pages?: NotebookPage[];
}

/** A recently-opened project, persisted locally so it can be reopened. */
export interface RecentProject {
  name: string;
  /** Absolute path to the `.graft` file. */
  projectPath: string;
  /** Engine and short label of the database (e.g. `app.db`,
   *  `me@db:5432/app`). Optional: entries saved before v7 have `dbPath`. */
  engine?: DbEngine;
  connectionLabel?: string;
  /** Pre-v7 entries only. */
  dbPath?: string | null;
  /** ISO timestamp of last open/save. */
  modifiedAt: string;
}

/** Who may do what on a database's tables, as the backend reads it (see
 *  `src-tauri/src/db/access.rs`): grants where they were made. What each role
 *  ends up with is worked out in `domain/access`. */
export interface DatabaseAccess {
  server: AccessServer;
  /** The role Graft is connected as. */
  current_role: string;
  roles: RoleInfo[];
  memberships: RoleMembership[];
  tables: SecuredTable[];
  /** PostgreSQL schemas; empty on MySQL. */
  schemas: SecuredObject[];
  table_grants: TableGrant[];
  /** MySQL grants on the whole database or server. */
  wide_grants: WideGrant[];
  /** What this reading leaves out, for the user. */
  notes: string[];
}

export type AccessServer = "postgres" | "mysql" | "mariadb";

export interface RoleInfo {
  /** The role's name on PostgreSQL (empty for PUBLIC), `user@host` on MySQL. */
  id: string;
  name: string;
  /** MySQL: where the account connects from; empty for a MariaDB role. */
  host?: string;
  kind: "user" | "role" | "everyone";
  can_login: boolean;
  is_admin: boolean;
  is_system: boolean;
  owns_objects: boolean;
  holds_grants: boolean;
  /** PostgreSQL: the other databases where it owns or may use something. */
  other_databases: string[];
}

export interface RoleMembership {
  role: string;
  member: string;
  /** Whether the role's privileges apply without a `SET ROLE` first. */
  is_automatic: boolean;
}

export interface SecuredTable {
  name: string;
  kind: "table" | "view";
  owner?: string;
  schema?: string;
  /** Sequences behind its `serial` columns: inserting needs them too. */
  sequences: SecuredObject[];
}

/** A PostgreSQL schema or sequence, and the roles granted `USAGE` on it. */
export interface SecuredObject {
  name: string;
  owner: string;
  users: string[];
}

export interface TableGrant {
  role: string;
  table: string;
  privilege: string;
  /** The only columns it covers; absent for the whole table. */
  columns?: string[];
  is_grantable: boolean;
  grantor?: string;
}

export interface WideGrant {
  role: string;
  level: "database" | "server";
  privilege: string;
  is_grantable: boolean;
}
