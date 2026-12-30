import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SqlBlockData } from "../types";
import type { DbConnection } from "../domain/connections";
import { fingerprintSql } from "../domain/migrationStatus";
import { setCell, totalRowEdits } from "../domain/rowEdits";
import { NO_CHANGES_SQL } from "../domain/rowEditsSql";
import { accessOf, role } from "../test/access";
import { col, table } from "../test/schema";

// The store talks to the backend through Tauri IPC and native dialogs: replace
// both with in-memory fakes.
const files = new Map<string, string>();
const existingDatabases = new Set<string>(["/tmp/x.db"]);
const executedSql: string[] = [];
const executedOn: unknown[] = [];
/** The scripts the backend was asked to apply entirely or not at all. */
const transactionScripts: string[] = [];
/** The row changes the backend was asked to apply, statement by statement. */
const appliedRowChanges: string[][] = [];
const executedStatements: unknown[] = [];
const keychain = new Map<string, string>();
let failingSql: string | null = null;
/** What the backend rejects `failingSql` with. */
let failure: unknown = new Error("boom");
let sessionResets = 0;
/** What the backend keeps about Claude: allowed databases by project, and production servers. */
const claudeGrants = new Map<string, unknown[]>();
let productionServers: unknown[] = [];
let isInTransaction: boolean | null = false;
let introspectedTables: unknown[] = [];
/** What the backend answers when asked who may do what; an Error is thrown. */
let accessAnswer: unknown = null;
let accessReads = 0;
/** What the backend was asked to set as passwords. */
const passwordChanges: unknown[] = [];
let isPasswordRefused = false;
/** What `/tmp/other.db` answers, for schema comparisons. */
const OTHER_DATABASE = "/tmp/other.db";
let otherIntrospectedTables: unknown[] = [];
const TWO_RESULTS_SCRIPT = "SELECT count(*) AS total FROM t; SELECT 1 AS x";

/** Read by the row-edit tests. */
const PEOPLE_QUERY = "SELECT * FROM people";

const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
  switch (command) {
    case "load_notebook":
      return files.get(args!.path as string);
    case "save_notebook": {
      const path = args!.path as string;
      const isOutdated = args!.expected !== null && files.has(path) && files.get(path) !== args!.expected;
      if (!isOutdated) files.set(path, args!.contents as string);
      return !isOutdated;
    }
    case "write_text_file":
      files.set(args!.path as string, args!.contents as string);
      return null;
    case "write_sql_files": {
      const written = args!.files as { name: string; contents: string }[];
      for (const file of written) files.set(`${args!.directory}/${file.name}`, file.contents);
      return written.length;
    }
    case "read_sql_files":
      return [
        { name: "002_add_orders.sql", contents: "CREATE TABLE orders (id int);" },
        { name: "001_create_users.sql", contents: "-- Create users\nCREATE TABLE users (id int);\n" },
        { name: "001_create_users.down.sql", contents: "DROP TABLE users;" },
      ];
    case "path_exists":
      return existingDatabases.has(args!.path as string);
    case "introspect_schema":
      return {
        tables: (args!.connection as { path?: string }).path === OTHER_DATABASE ? otherIntrospectedTables : introspectedTables,
        routines: [],
      };
    case "read_access": {
      accessReads += 1;
      const answer = await accessAnswer;
      if (answer instanceof Error) throw answer;
      return answer;
    }
    case "set_role_password":
      if (isPasswordRefused) throw new Error("not allowed");
      passwordChanges.push({ role: args!.role, password: args!.newPassword });
      return null;
    case "create_project_paths":
      return { projectPath: `${args!.dir}/${args!.name}.graft`, dbPath: `${args!.dir}/${args!.name}.db` };
    case "cancel_query":
      return false;
    case "transaction_state":
      return isInTransaction;
    case "reset_session":
      sessionResets += 1;
      return null;
    case "save_password":
      keychain.set(args!.credentialId as string, args!.password as string);
      return null;
    case "delete_password":
      keychain.delete(args!.credentialId as string);
      return null;
    case "execute_parameterized_sql":
      executedStatements.push(args!.statement);
      return { columns: ["x"], rows: [[1]], rows_affected: 0, elapsed_ms: 1 };
    case "apply_row_changes": {
      const statements = args!.statements as string[];
      const sql = statements.join("");
      executedSql.push(sql);
      appliedRowChanges.push(statements);
      if (sql === failingSql) throw failure;
      return { columns: [], rows: [], rows_affected: statements.length - 2, elapsed_ms: 1 };
    }
    case "claude_write_access": {
      const databases = args!.databases as unknown[];
      const granted = claudeGrants.get(args!.projectPath as string);
      const isGranted = (database: unknown) =>
        granted?.some((candidate) => JSON.stringify(candidate) === JSON.stringify(database)) ?? false;
      // Same host is enough here; the backend has its own rule and tests.
      const markedServer = (database: unknown) =>
        productionServers.find((server) => (server as { host: string }).host === (database as { host?: string }).host);
      return {
        isAllowed: granted !== undefined,
        covered: databases.map(isGranted),
        productionServers: databases.map((database) => markedServer(database) ?? null),
      };
    }
    case "allow_claude_writes":
      claudeGrants.set(args!.projectPath as string, args!.databases as unknown[]);
      return null;
    case "forbid_claude_writes":
      claudeGrants.delete(args!.projectPath as string);
      return null;
    case "cover_database_for_claude":
      claudeGrants.get(args!.projectPath as string)?.push(args!.database);
      return claudeGrants.has(args!.projectPath as string);
    case "sync_production_servers":
      productionServers = [...productionServers, ...(args!.servers as unknown[])];
      return productionServers;
    case "set_production_server":
      productionServers = args!.isProduction ? [...productionServers, args!.server] : [];
      return null;
    case "execute_sql": {
      const sql = args!.sql as string;
      executedSql.push(sql);
      executedOn.push(args!.connection);
      if (args!.isTransaction) transactionScripts.push(sql);
      if (sql === failingSql) throw failure;
      if (sql.includes(PEOPLE_QUERY)) {
        return { columns: ["id", "name"], rows: [[1, "Ada"], [2, "Bob"]], rows_affected: 0, elapsed_ms: 1 };
      }
      if (sql.startsWith(TWO_RESULTS_SCRIPT)) {
        const earlier_result_sets = [{ columns: ["total"], rows: [[3]], total_rows: 1, truncated: false }];
        return { columns: ["x"], rows: [[1]], rows_affected: 0, elapsed_ms: 1, earlier_result_sets };
      }
      return { columns: ["x"], rows: [[1]], rows_affected: 0, elapsed_ms: 1 };
    }
  }
  throw new Error(`unexpected command ${command}`);
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const confirmDialog = vi.fn(async () => false);
const pickExportFile = vi.fn(async (): Promise<string | null> => "/out/export.sql");
vi.mock("../native", () => ({
  confirmDialog,
  pickExportFile,
  pickExportDirectory: vi.fn(async () => "/out/migrations"),
  pickImportDirectory: vi.fn(async () => "/repo/migrations"),
  pickImportFile: vi.fn(),
  pickProjectFile: vi.fn(),
  pickSqliteFile: vi.fn(),
  setUnsavedChanges: vi.fn(async () => undefined),
}));

const { useGraftStore, hasUnsavedChanges } = await import("./useGraftStore");
const store = useGraftStore;
const { registerCanvasView } = await import("../canvas/canvasView");
const { CANVAS_STEP_DELAY_MS } = await import("./slices/historySlice");
const { isSqlNode } = await import("./canvasModel");
const { rowTargetOf } = await import("./pendingRowEdits");
const { activeAccess, activeAccessError } = await import("./slices/accessSlice");
const { canClaudeWrite } = await import("../claudeAccess");
const unsaved = () => hasUnsavedChanges(store.getState());

function writeProject(path: string, name: string, extra: Record<string, unknown> = {}) {
  files.set(
    path,
    JSON.stringify({ version: 5, name, dbType: "sqlite", dbPath: "/tmp/x.db", pages: [], ...extra }),
  );
}

beforeEach(async () => {
  // Auto-save timers would outlive a test and write into the next one.
  store.setState({ isAutoSaveEnabled: false });
  files.clear();
  executedSql.length = 0;
  executedOn.length = 0;
  transactionScripts.length = 0;
  appliedRowChanges.length = 0;
  executedStatements.length = 0;
  keychain.clear();
  claudeGrants.clear();
  productionServers = [];
  failingSql = null;
  failure = new Error("boom");
  introspectedTables = [];
  accessAnswer = null;
  passwordChanges.length = 0;
  isPasswordRefused = false;
  writeProject("/p/a.graft", "a");
  writeProject("/p/b.graft", "b");
  // Leave whatever the previous test did without being asked to confirm.
  confirmDialog.mockReset();
  confirmDialog.mockResolvedValue(true);
  await store.getState().openProjectByPath("/p/a.graft");
  confirmDialog.mockReset();
  confirmDialog.mockResolvedValue(false);
});

describe("unsaved changes", () => {
  it("starts clean after opening a project", () => {
    expect(store.getState().projectName).toBe("a");
    expect(unsaved()).toBe(false);
  });

  it("counts edits but not run results", async () => {
    store.getState().addBlock("query");
    expect(unsaved()).toBe(true);
    await store.getState().saveProject();
    expect(unsaved()).toBe(false);

    const id = store.getState().nodes[0].id;
    await store.getState().runBlock(id);
    expect(store.getState().nodes[0].data.status).toBe("success");
    expect(unsaved()).toBe(false);
  });

  it("counts a project rename", () => {
    store.getState().renameProject("renamed");
    expect(unsaved()).toBe(true);
  });

  it("asks before discarding, and keeps the project when refused", async () => {
    store.getState().addBlock("query");
    confirmDialog.mockResolvedValueOnce(false);
    await store.getState().openProjectByPath("/p/b.graft");
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(store.getState().projectName).toBe("a");
    expect(store.getState().nodes).toHaveLength(1);

    confirmDialog.mockResolvedValueOnce(true);
    await store.getState().openProjectByPath("/p/b.graft");
    expect(store.getState().projectName).toBe("b");
  });

  it("doesn't ask when nothing changed", async () => {
    await store.getState().openProjectByPath("/p/b.graft");
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(store.getState().projectName).toBe("b");
  });

  it("updates the debounced dirty flag for the UI", async () => {
    vi.useFakeTimers();
    try {
      store.getState().addBlock("query");
      expect(store.getState().isDirty).toBe(false);
      await vi.runAllTimersAsync();
      expect(store.getState().isDirty).toBe(true);
      await store.getState().saveProject();
      expect(store.getState().isDirty).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("auto-save", () => {
  it("saves the project once changes have settled", async () => {
    vi.useFakeTimers();
    try {
      store.setState({ isAutoSaveEnabled: true });
      store.getState().addBlock("query");
      await vi.advanceTimersByTimeAsync(5000);

      expect(unsaved()).toBe(false);
      expect(files.get("/p/a.graft")).toContain('"blockType": "query"');
    } finally {
      store.setState({ isAutoSaveEnabled: false });
      vi.useRealTimers();
    }
  });

  it("leaves changes unsaved when turned off", async () => {
    vi.useFakeTimers();
    try {
      store.getState().addBlock("query");
      await vi.advanceTimersByTimeAsync(5000);
      expect(unsaved()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("replace in all blocks", () => {
  it("replaces in every page and reports what changed", () => {
    const first = store.getState().addBlock("query");
    store.getState().updateSql(first, "SELECT * FROM users JOIN users_archive USING (id)");
    store.getState().addPage();
    const second = store.getState().addBlock("query");
    store.getState().updateSql(second, "DELETE FROM Users");

    const query = { text: "users", isCaseSensitive: false, isWholeWord: true };
    expect(store.getState().replaceInAllBlocks(query, "accounts")).toEqual({ matchCount: 2, blockCount: 2 });

    const allSql = store
      .getState()
      .pages.flatMap((page) => (page.id === store.getState().activePageId ? store.getState().nodes : page.nodes))
      .map((node) => (node.data as { sql?: string }).sql)
      .filter(Boolean);
    expect(allSql).toEqual(["SELECT * FROM accounts JOIN users_archive USING (id)", "DELETE FROM accounts"]);
  });
});

describe("running a zone", () => {
  it("runs only the blocks inside the zone", async () => {
    store.getState().addGroup({ x: 0, y: 0 });
    const zoneId = store.getState().nodes.find((node) => node.type === "group")!.id;
    const inside = store.getState().addBlock("query", { x: 2000, y: 0 });
    const outside = store.getState().addBlock("query", { x: 4000, y: 0 });
    store.getState().updateSql(inside, "SELECT 'inside'");
    store.getState().updateSql(outside, "SELECT 'outside'");
    store.getState().reparentNode(inside, zoneId, { x: 20, y: 40 });

    await store.getState().runZone(zoneId);
    expect(executedSql).toContain("SELECT 'inside'");
    expect(executedSql).not.toContain("SELECT 'outside'");
  });
});

describe("moving a block to another page", () => {
  it("takes the block and its result block, and drops links to blocks left behind", async () => {
    const firstPageId = store.getState().activePageId;
    store.getState().addPage();
    const secondPageId = store.getState().activePageId;
    store.getState().switchPage(firstPageId);
    const staying = store.getState().addBlock("query");
    const moving = store.getState().addBlock("query");
    store.getState().connectBlocks({ source: staying, target: moving, sourceHandle: null, targetHandle: null });
    store.getState().setResultInSeparateBlock(moving, true);
    await store.getState().runBlock(moving);

    store.getState().moveBlockToPage(moving, secondPageId);

    const state = store.getState();
    expect(state.nodes.map((node) => node.id)).toEqual([staying]);
    expect(state.edges).toEqual([]);
    const secondPage = state.pages.find((page) => page.id === secondPageId)!;
    expect(secondPage.nodes.map((node) => node.type).sort()).toEqual(["resultBlock", "sqlBlock"]);
    expect(secondPage.edges.map((edge) => edge.data?.kind)).toEqual(["result"]);
  });
});

describe("selecting a block", () => {
  it("selects that block alone and makes it the focused one", () => {
    const first = store.getState().addBlock("query");
    const second = store.getState().addBlock("query");
    store.getState().selectOnlyBlock(first);

    store.getState().selectOnlyBlock(second);

    const selected = store.getState().nodes.filter((node) => node.selected).map((node) => node.id);
    expect(selected).toEqual([second]);
    expect(store.getState().focusedBlockId).toBe(second);
  });

  it("moves to whatever was just added, in place of the previous selection", () => {
    const selectedIds = () => store.getState().nodes.filter((node) => node.selected).map((node) => node.id);
    const block = store.getState().addBlock("query");
    expect(selectedIds()).toEqual([block]);

    const note = store.getState().addNote();
    expect(selectedIds()).toEqual([note]);

    store.getState().duplicateBlock(block);
    expect(selectedIds()).toEqual([store.getState().focusedBlockId]);
    expect(store.getState().focusedBlockId).not.toBe(block);
  });

  it("keeps the last SQL block focused when a note is selected", () => {
    const block = store.getState().addBlock("query");
    store.getState().addNote();
    const note = store.getState().nodes.find((node) => node.type === "note")!;

    store.getState().selectOnlyBlock(note.id);

    expect(store.getState().nodes.find((node) => node.id === note.id)?.selected).toBe(true);
    expect(store.getState().focusedBlockId).toBe(block);
  });
});

describe("page viewports", () => {
  const viewport = { x: -300, y: 40, zoom: 0.8 };

  it("remembers where a page was looked at without changing the project", () => {
    store.getState().rememberPageViewport(store.getState().activePageId, viewport);
    expect(store.getState().pageViewports[store.getState().activePageId]).toEqual(viewport);
    expect(unsaved()).toBe(false);
  });

  it("keeps them when the same file is read again, and forgets them with another project", async () => {
    store.getState().rememberPageViewport("page", viewport);
    await store.getState().openProjectByPath("/p/a.graft");
    expect(store.getState().pageViewports.page).toEqual(viewport);
    await store.getState().openProjectByPath("/p/b.graft");
    expect(store.getState().pageViewports).toEqual({});
  });
});

describe("splitting a block", () => {
  it("chains one block per statement and hands the outgoing links to the last one", () => {
    const script = store.getState().addBlock("migration");
    const next = store.getState().addBlock("query");
    store.getState().updateSql(script, "CREATE TABLE t (a INT);\n-- seed\nINSERT INTO t VALUES (1);");
    store.getState().connectBlocks({ source: script, target: next, sourceHandle: null, targetHandle: null });

    store.getState().splitBlockIntoStatements(script);

    const state = store.getState();
    const seed = state.nodes.find((node) => node.type === "sqlBlock" && node.data.sql.startsWith("-- seed"))!;
    const sqlOf = (id: string) => state.nodes.find((node) => node.id === id)!.data.sql;
    expect(sqlOf(script)).toBe("CREATE TABLE t (a INT);");
    expect(seed.data).toMatchObject({ blockType: "migration" });
    const flowLinks = state.edges.map((edge) => [edge.source, edge.target]);
    expect(flowLinks).toEqual(expect.arrayContaining([[script, seed.id], [seed.id, next]]));
    expect(flowLinks).not.toContainEqual([script, next]);
  });
});

describe("canvas undo", () => {
  // A step closes once the canvas has been still for a moment.
  const pauseEditing = () => vi.advanceTimersByTime(CANVAS_STEP_DELAY_MS);
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("takes back a removal and a move, but never what was typed since", () => {
    const id = store.getState().addBlock("query", { x: 0, y: 0 });
    store.getState().updateSql(id, "SELECT 1");
    pauseEditing();
    store.getState().deleteNodes([id]);
    pauseEditing();

    store.getState().undoCanvasChange();
    const blockOf = () => store.getState().nodes.find((node) => node.id === id);
    expect(blockOf()?.data.sql).toBe("SELECT 1");

    store.getState().onNodesChange([{ id, type: "position", position: { x: 500, y: 0 } }]);
    pauseEditing();
    store.getState().updateSql(id, "SELECT 2");
    store.getState().undoCanvasChange();
    expect(blockOf()?.position).toEqual({ x: 0, y: 0 });
    expect(blockOf()?.data.sql).toBe("SELECT 2");

    store.getState().redoCanvasChange();
    expect(blockOf()?.position).toEqual({ x: 500, y: 0 });
    expect(store.getState().canRedoCanvas).toBe(false);
  });
});

describe("copy and paste", () => {
  it("pastes copies of the selected blocks, at the pointer, on another page", () => {
    const first = store.getState().addBlock("query", { x: 100, y: 100 });
    const second = store.getState().addBlock("query", { x: 700, y: 100 });
    store.getState().updateSql(first, "SELECT 1");
    store.getState().connectBlocks({ source: first, target: second, sourceHandle: null, targetHandle: null });
    store.setState({ nodes: store.getState().nodes.map((node) => ({ ...node, selected: true })) });
    store.getState().copySelection();

    store.getState().addPage();
    store.getState().pasteClipboard({ x: 0, y: 0 });

    const pasted = store.getState().nodes.filter((node) => node.type === "sqlBlock");
    expect(pasted.map((node) => node.position)).toEqual(expect.arrayContaining([{ x: 0, y: 0 }, { x: 600, y: 0 }]));
    expect(pasted.some((node) => node.id === first)).toBe(false);
    expect(pasted.find((node) => node.position.x === 0)?.data.sql).toBe("SELECT 1");
    expect(store.getState().edges).toHaveLength(1);
  });
});

describe("result baseline", () => {
  it("keeps the displayed result for the session, never in the file", async () => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "SELECT 1");
    await store.getState().runBlock(id);

    store.getState().setResultBaseline(id, true);
    const baselineOf = () => (store.getState().nodes.find((node) => node.id === id)!.data as SqlBlockData).baseline;
    expect(baselineOf()?.columns.length).toBeGreaterThan(0);

    await store.getState().saveProject();
    const savedNodes = JSON.parse(files.get("/p/a.graft")!).pages[0].nodes as { data: object }[];
    expect(savedNodes.some((node) => "baseline" in node.data)).toBe(false);

    store.getState().setResultBaseline(id, false);
    expect(baselineOf()).toBeUndefined();
  });
});

describe("migrations", () => {
  const appliedOf = (id: string) =>
    (store.getState().nodes.find((node) => node.id === id)!.data as SqlBlockData).appliedMigration;

  it("marks a migration applied once it ran in full, and saves the mark", async () => {
    const id = store.getState().addBlock("migration");
    store.getState().updateSql(id, "CREATE TABLE t (id INTEGER);");

    await store.getState().runBlock(id, { from: 0, to: 6 });
    expect(appliedOf(id)).toBeUndefined();

    await store.getState().runBlock(id);
    expect(appliedOf(id)?.target).toBe("x.db");

    await store.getState().saveProject();
    const savedNodes = JSON.parse(files.get("/p/a.graft")!).pages[0].nodes as { data: SqlBlockData }[];
    expect(savedNodes.some((node) => node.data.appliedMigration?.target === "x.db")).toBe(true);
  });

  it("runs only the migrations still to apply, in page order", async () => {
    const applied = store.getState().addBlock("migration", { x: 0, y: 0 });
    const edited = store.getState().addBlock("migration", { x: 600, y: 0 });
    const pending = store.getState().addBlock("migration", { x: 1200, y: 0 });
    const query = store.getState().addBlock("query", { x: 1800, y: 0 });
    store.getState().updateSql(applied, "CREATE TABLE a (id INTEGER);");
    store.getState().updateSql(edited, "CREATE TABLE b (id INTEGER);");
    store.getState().updateSql(pending, "CREATE TABLE c (id INTEGER);");
    store.getState().updateSql(query, "SELECT 1");
    store.getState().setMigrationApplied(applied, true);
    store.getState().setMigrationApplied(edited, true);
    store.getState().updateSql(edited, "CREATE TABLE b (id INTEGER, name TEXT);");
    executedSql.length = 0;

    await store.getState().runPendingMigrations();
    expect(executedSql).toEqual(["CREATE TABLE b (id INTEGER, name TEXT);", "CREATE TABLE c (id INTEGER);"]);
  });
});

describe("scripts returning several results", () => {
  it("shows the last result first and switches to an earlier one", async () => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, TWO_RESULTS_SCRIPT);
    await store.getState().runBlock(id);
    const resultOf = () => (store.getState().nodes.find((node) => node.id === id)!.data as SqlBlockData).result!;
    expect(resultOf().columns).toEqual(["x"]);

    store.getState().showStatementResult(id, 0);
    expect(resultOf()).toMatchObject({ columns: ["total"], rows: [[3]], shown_statement_result: 0 });
  });
});

describe("conditional links", () => {
  it("skips what follows an unmet condition, runs the rest, and saves the condition", async () => {
    const check = store.getState().addBlock("query", { x: 0, y: 0 });
    const fix = store.getState().addBlock("script", { x: 600, y: 0 });
    const after = store.getState().addBlock("query", { x: 1200, y: 0 });
    const independent = store.getState().addBlock("query", { x: 0, y: 600 });
    store.getState().updateSql(check, "SELECT 'problem'");
    store.getState().updateSql(fix, "UPDATE t SET fixed = 1");
    store.getState().updateSql(after, "SELECT 'after'");
    store.getState().updateSql(independent, "SELECT 'independent'");
    store.getState().renameBlock(fix, "Fix");
    store.getState().renameBlock(after, "After the fix");
    store.getState().connectBlocks({ source: check, target: fix, sourceHandle: null, targetHandle: null });
    store.getState().connectBlocks({ source: fix, target: after, sourceHandle: null, targetHandle: null });
    const checkLink = store.getState().edges.find((edge) => edge.source === check)!;
    store.getState().setLinkCondition(checkLink.id, "ifNoRows");
    executedSql.length = 0;

    await store.getState().runAll();
    expect(executedSql).toEqual(["SELECT 'problem'", "SELECT 'independent'"]);
    const toasts = store.getState().toasts;
    expect(toasts[toasts.length - 1]?.message).toMatch(/Skipped "Fix", "After the fix": a link condition/);

    await store.getState().saveProject();
    const savedEdges = JSON.parse(files.get("/p/a.graft")!).pages[0].edges as { condition?: string }[];
    expect(savedEdges.filter((edge) => edge.condition === "ifNoRows")).toHaveLength(1);
  });
});

describe("schema changes", () => {
  it("tells once, at the end of a chain, what it changed in the schema", async () => {
    const first = store.getState().addBlock("migration", { x: 0, y: 0 });
    const second = store.getState().addBlock("migration", { x: 600, y: 0 });
    store.getState().updateSql(first, "CREATE TABLE a (id INTEGER);");
    store.getState().updateSql(second, "CREATE TABLE b (id INTEGER);");
    introspectedTables = ["a", "b"].map((name) => ({ name, kind: "table", columns: [], foreign_keys: [] }));
    const toastCountBefore = store.getState().toasts.length;

    await store.getState().runPendingMigrations();
    await vi.waitFor(() => expect(store.getState().dbSchema).toHaveLength(2));

    const newToasts = store.getState().toasts.slice(toastCountBefore);
    expect(newToasts.map((toast) => toast.message)).toEqual(["Schema changed: +2 tables"]);
  });
});

describe("merging blocks", () => {
  it("joins the selected blocks in run order into the first one, keeping outside links", () => {
    const later = store.getState().addBlock("query", { x: 0, y: 0 });
    const first = store.getState().addBlock("migration", { x: 0, y: 900 });
    const outside = store.getState().addBlock("query", { x: 900, y: 900 });
    store.getState().updateSql(later, "INSERT INTO t VALUES (1)");
    store.getState().updateSql(first, "CREATE TABLE t (a INT)\n-- table");
    const link = (source: string, target: string) =>
      store.getState().connectBlocks({ source, target, sourceHandle: null, targetHandle: null });
    link(first, later);
    link(later, outside);
    store.setState({
      nodes: store.getState().nodes.map((node) => ({ ...node, selected: node.id === first || node.id === later })),
    });

    store.getState().mergeSelectedBlocks();

    const state = store.getState();
    expect(state.nodes.some((node) => node.id === later)).toBe(false);
    const merged = state.nodes.find((node) => node.id === first)!;
    expect(merged.data.sql).toBe("CREATE TABLE t (a INT)\n-- table\n;\n\nINSERT INTO t VALUES (1);");
    expect(state.edges.map((edge) => [edge.source, edge.target])).toEqual([[first, outside]]);
  });
});

describe("arranging nodes", () => {
  it("aligns the selected nodes and leaves the others alone", () => {
    const first = store.getState().addBlock("query", { x: 100, y: 0 });
    const second = store.getState().addBlock("query", { x: 300, y: 900 });
    const untouched = store.getState().addBlock("query", { x: 2000, y: 0 });
    store.setState({
      nodes: store.getState().nodes.map((node) => ({ ...node, selected: node.id === first || node.id === second })),
    });

    store.getState().arrangeSelectedNodes("align-left");

    const positionOf = (id: string) => store.getState().nodes.find((node) => node.id === id)!.position;
    expect(positionOf(second)).toEqual({ x: 100, y: 900 });
    expect(positionOf(first)).toEqual({ x: 100, y: 0 });
    expect(positionOf(untouched)).toEqual({ x: 2000, y: 0 });
  });
});

describe("diagnostics zone", () => {
  it("opens the engine's health checks as blocks inside one zone, without running them", () => {
    const zoneId = store.getState().addDiagnosticsZone()!;

    const state = store.getState();
    const zone = state.nodes.find((node) => node.id === zoneId)!;
    const checks = state.nodes.filter((node) => node.parentId === zoneId);
    expect(zone.data).toMatchObject({ title: "Diagnostics · SQLite" });
    expect(checks.map((node) => node.type)).toEqual(Array(5).fill("sqlBlock"));
    for (const check of checks) {
      expect(check.position.x + check.width!).toBeLessThanOrEqual(zone.width!);
      expect(check.position.y + check.height!).toBeLessThanOrEqual(zone.height!);
    }
    expect(executedSql).toEqual([]);
  });
});

describe("placing new nodes", () => {
  it("never drops a new block or note on top of another", () => {
    const spot = { x: 400, y: 300 };
    const first = store.getState().addBlock("query", spot);
    const second = store.getState().addBlock("query", spot);
    const note = store.getState().addNote(spot);
    const positionOf = (id: string) => store.getState().nodes.find((node) => node.id === id)!.position;

    expect(positionOf(first)).toEqual(spot);
    expect(positionOf(second).y).toBeGreaterThan(spot.y);
    expect(positionOf(note).y).toBeGreaterThan(positionOf(second).y);
  });

  describe("with a canvas on screen", () => {
    const VIEW_CENTRE = { x: 5000, y: 3000 };
    const newNodePosition = (size: { width: number; height: number }) => ({
      x: VIEW_CENTRE.x - size.width / 2,
      y: VIEW_CENTRE.y - size.height / 2,
    });
    const revealNodes = vi.fn();
    let hideCanvas: () => void;
    const revealedIds = async () => {
      await Promise.resolve();
      return revealNodes.mock.calls;
    };

    beforeEach(async () => {
      await Promise.resolve();
      revealNodes.mockReset();
      store.setState({
        nodes: [],
        edges: [],
        dbSchema: [{ name: "customers", kind: "table", columns: [], foreign_keys: [] }],
        snippets: [{ id: "favorite", name: "recent", sql: "SELECT 1", blockType: "query" }],
      });
      hideCanvas = registerCanvasView({ newNodePosition, revealNodes });
    });
    afterEach(() => hideCanvas());

    const migrations = [
      { title: "Users", sql: "CREATE TABLE users (id int);" },
      { title: "Orders", sql: "CREATE TABLE orders (id int);" },
    ];
    it.each<[string, () => unknown]>([
      ["a block", () => store.getState().addBlock("migration")],
      ["a note", () => store.getState().addNote()],
      ["a zone", () => store.getState().addGroup()],
      ["the diagnostics", () => store.getState().addDiagnosticsZone()],
      ["a table preview", () => store.getState().addSelectBlock("customers")],
      ["a table statement", () => store.getState().addTableStatementBlock("customers", "insert")],
      ["a drawn table", () => store.getState().addTableNode("customers")],
      ["the schema as SQL", () => store.getState().addSchemaDumpBlock()],
      ["a favorite", () => store.getState().addBlockFromSnippet("favorite")],
      ["imported migrations", () => store.getState().openMigrationZone("Migrations", migrations)],
    ])("puts %s in the middle of the view and shows it", async (_name, create) => {
      create();
      const created = store.getState().nodes.find((node) => node.selected)!;
      expect(created.position.x + created.width! / 2).toBe(VIEW_CENTRE.x);
      expect(await revealedIds()).toEqual([[[created.id]]]);
    });

    it("shows the copies of a duplication and of a paste", async () => {
      const block = store.getState().addBlock("query");
      await revealedIds();
      revealNodes.mockReset();

      store.getState().duplicateBlock(block);
      store.getState().copySelection();
      expect(await revealedIds()).toEqual([[[store.getState().focusedBlockId]]]);

      revealNodes.mockReset();
      store.getState().pasteClipboard();
      const pasted = store.getState().nodes.find((node) => node.selected)!;
      expect(await revealedIds()).toEqual([[[pasted.id]]]);
    });

    it("shows a plan together with its query, in one move", async () => {
      const block = store.getState().addBlock("query");
      await revealedIds();
      revealNodes.mockReset();

      const plan = store.getState().explainBlock(block);
      expect(await revealedIds()).toEqual([[[plan, block]]]);
    });

    it("shifts a new zone from the one it would hide", () => {
      store.getState().addGroup();
      store.getState().addGroup();
      const [first, second] = store.getState().nodes;
      expect(second.position).not.toEqual(first.position);
    });
  });
});

describe("links", () => {
  const addQuery = (sql: string) => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, sql);
    return id;
  };

  it("draws flow links and refuses loops", () => {
    const first = addQuery("SELECT 1");
    const second = addQuery("SELECT 2");
    store.getState().connectBlocks({ source: first, target: second, sourceHandle: null, targetHandle: null });
    expect(store.getState().edges).toHaveLength(1);

    store.getState().connectBlocks({ source: second, target: first, sourceHandle: null, targetHandle: null });
    expect(store.getState().edges).toHaveLength(1);
    expect(store.getState().toasts[store.getState().toasts.length - 1]?.message).toMatch(/loop/);
  });

  it("removes the links of a deleted block", () => {
    const first = addQuery("SELECT 1");
    const second = addQuery("SELECT 2");
    store.getState().connectBlocks({ source: first, target: second, sourceHandle: null, targetHandle: null });
    store.getState().deleteNodes([first]);
    expect(store.getState().edges).toEqual([]);
  });

  it("runs a chain in link order and stops at the first error", async () => {
    const first = addQuery("SELECT 'first'");
    const second = addQuery("SELECT 'second'");
    const third = addQuery("SELECT 'third'");
    const connect = (source: string, target: string) =>
      store.getState().connectBlocks({ source, target, sourceHandle: null, targetHandle: null });
    connect(third, second);
    connect(second, first);

    await store.getState().runChain(third);
    expect(executedSql).toEqual(["SELECT 'third'", "SELECT 'second'", "SELECT 'first'"]);

    executedSql.length = 0;
    failingSql = "SELECT 'second'";
    await store.getState().runChain(third);
    expect(executedSql).toEqual(["SELECT 'third'", "SELECT 'second'"]);
    const statusOf = (id: string) => store.getState().nodes.find((node) => node.id === id)?.data.status;
    expect(statusOf(second)).toBe("error");
    expect(statusOf(first)).toBe("idle");
  });

  it("migrates untyped links from older files", async () => {
    writeProject("/p/old.graft", "old", {
      version: 4,
      pages: [
        {
          id: "p1",
          name: "Page 1",
          nodes: [
            { id: "a", type: "sqlBlock", position: { x: 0, y: 0 }, data: { title: "A", blockType: "query", sql: "" } },
            { id: "b", type: "sqlBlock", position: { x: 0, y: 0 }, data: { title: "B", blockType: "query", sql: "" } },
            { id: "r", type: "resultBlock", position: { x: 0, y: 0 }, data: { sourceId: "a", sourceTitle: "A" } },
          ],
          edges: [
            { id: "e1", source: "a", target: "b" },
            { id: "e2", source: "a", target: "r" },
          ],
        },
      ],
    });
    await store.getState().openProjectByPath("/p/old.graft");
    const kinds = store.getState().edges.map((edge) => edge.data?.kind);
    expect(kinds).toEqual(["flow", "result"]);
  });
});

describe("database file", () => {
  it("refuses to run against a database file that disappeared", async () => {
    writeProject("/p/lost.graft", "lost", { dbPath: "/tmp/gone.db" });
    await store.getState().openProjectByPath("/p/lost.graft");
    await vi.waitFor(() => expect(store.getState().dbStatus).toBe("missing"));

    const id = store.getState().addBlock("query");
    await store.getState().runBlock(id);
    expect(executedSql).toEqual([]);
    expect(store.getState().nodes[0].data.status).toBe("error");
  });
});

describe("database connections", () => {
  const server = {
    engine: "postgres" as const,
    host: "db.internal",
    port: 5432,
    database: "app",
    user: "me",
    sslMode: "require" as const,
  };

  it("reads the SQLite path of files saved before v7", () => {
    expect(store.getState().connection).toEqual({ engine: "sqlite", path: "/tmp/x.db" });
  });

  it("keeps a server password in the keychain, never in the project file", async () => {
    confirmDialog.mockResolvedValue(true);
    const isCreated = await store.getState().createProject({
      name: "prod",
      directory: "/p",
      database: { engine: "server", server, password: "s3cret" },
      withSampleCanvas: true,
    });
    expect(isCreated).toBe(true);

    const connection = store.getState().connection;
    expect(connection).toMatchObject({ engine: "postgres", host: "db.internal" });
    const credentialId = connection?.engine === "postgres" ? connection.credentialId : undefined;
    expect(keychain.get(credentialId!)).toBe("s3cret");

    const saved = files.get("/p/prod.graft")!;
    expect(saved).not.toContain("s3cret");
    expect(JSON.parse(saved)).toMatchObject({ version: 8, connection: { engine: "postgres", credentialId } });

    // The sample chain is written for the server's dialect.
    const seed = store.getState().nodes.find((node) => node.data.title === "Seed data");
    expect(seed?.data.sql).toContain("ON CONFLICT DO NOTHING");

    const report = store.getState().nodes.find((node) => node.data.title === "Revenue by customer")!;
    await store.getState().runBlock(report.id);
    expect(executedOn[executedOn.length - 1]).toEqual(connection);
  });

  it("forgets the saved password when the field is cleared", async () => {
    keychain.set("graft-old", "x");
    await store.getState().changeConnection({ ...server, credentialId: "graft-old" }, "");
    expect(keychain.has("graft-old")).toBe(false);
    expect(store.getState().connection).not.toHaveProperty("credentialId", "graft-old");
  });

  it("remembers a server connection once it works, for the next project", async () => {
    store.setState({ savedConnections: [] });
    await store.getState().changeConnection(server, null);
    expect(store.getState().savedConnections.map((saved) => saved.connection)).toEqual([server]);
  });

  it("reuses the keychain password of a saved connection for a new project", async () => {
    keychain.set("graft-shared", "s3cret");
    confirmDialog.mockResolvedValue(true);
    await store.getState().createProject({
      name: "second",
      directory: "/p",
      database: { engine: "server", server: { ...server, credentialId: "graft-shared" }, password: null },
      withSampleCanvas: false,
    });
    expect(keychain.get("graft-shared")).toBe("s3cret");
    expect(store.getState().connection).toHaveProperty("credentialId", "graft-shared");
  });

  it("generates SQL in the project's dialect", () => {
    store.setState({ connection: { ...server, engine: "mysql", port: 3306 } });
    store.getState().addSelectBlock("orders");
    const nodes = store.getState().nodes;
    expect(nodes[nodes.length - 1].data.sql).toBe("SELECT * FROM `orders` LIMIT 100;");
  });
});

describe("run history", () => {
  it("records each run of a block, newest first, without saving it in the file", async () => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "SELECT 1");
    await store.getState().runBlock(id);
    store.getState().updateSql(id, "SELECT 'broken'");
    failingSql = "SELECT 'broken'";
    await store.getState().runBlock(id);

    const block = store.getState().nodes.find((node) => node.id === id)!;
    const history = (block.data as { history: { sql: string; status: string; rowCount: number | null }[] }).history;
    expect(history.map((run) => [run.sql, run.status])).toEqual([
      ["SELECT 'broken'", "error"],
      ["SELECT 1", "success"],
    ]);
    expect(history[1].rowCount).toBe(1);

    await store.getState().saveProject();
    expect(JSON.parse(files.get("/p/a.graft")!).pages[0].nodes.some((node: { data: object }) => "history" in node.data)).toBe(false);
  });
});

describe("block tags", () => {
  it("saves a block's tags in the project file, and no empty list once they are all removed", async () => {
    const id = store.getState().addBlock("query");
    store.getState().setBlockTags(id, ["perf", "audit"]);
    expect(unsaved()).toBe(true);
    await store.getState().saveProject();
    const savedBlock = () =>
      JSON.parse(files.get("/p/a.graft")!).pages[0].nodes.find((node: { id: string }) => node.id === id);
    expect(savedBlock().data.tags).toEqual(["perf", "audit"]);

    store.getState().setBlockTags(id, []);
    await store.getState().saveProject();
    expect("tags" in savedBlock().data).toBe(false);
  });

  it("filters by a tag only while the page uses it", async () => {
    const { activeBlockTag } = await import("./activeBlockTag");
    const id = store.getState().addBlock("query");
    store.getState().setBlockTags(id, ["perf"]);
    store.getState().filterBlocksByTag("perf");
    expect(activeBlockTag(store.getState())).toBe("perf");
    store.getState().filterBlocksByTag("elsewhere");
    expect(activeBlockTag(store.getState())).toBeNull();
  });

  it("shows the sidebar when filtering the block list by a tag", () => {
    if (store.getState().isSidebarVisible) store.getState().toggleSidebar();
    store.getState().filterBlocksByTag("perf");
    expect(store.getState().blockTagFilter).toBe("perf");
    expect(store.getState().isSidebarVisible).toBe(true);
  });
});

describe("notes", () => {
  it("saves a note's text with the page and opens it again as a note", async () => {
    const id = store.getState().addNote({ x: 10, y: 20 });
    store.getState().updateNoteText(id, "Run the backfill before v2.3");
    await store.getState().saveProject();

    const savedNote = JSON.parse(files.get("/p/a.graft")!).pages[0].nodes.find((node: { id: string }) => node.id === id);
    expect(savedNote.type).toBe("note");
    expect(savedNote.data).toEqual({ text: "Run the backfill before v2.3", width: 280, height: 180 });

    await store.getState().openProjectByPath("/p/a.graft");
    const reopened = store.getState().nodes.find((node) => node.id === id)!;
    expect(reopened.type).toBe("note");
    expect(reopened.data.text).toBe("Run the backfill before v2.3");
  });
});

describe("page export", () => {
  it("writes the notes, then the blocks in execution order with favorites expanded", async () => {
    store.setState({ nodes: [], edges: [] });
    const second = store.getState().openSqlBlock({ title: "Second", blockType: "query", sql: "SELECT 2;" }, { x: 0, y: 0 });
    const first = store
      .getState()
      .openSqlBlock({ title: "First", blockType: "migration", sql: "SELECT {{one}};" }, { x: 0, y: 500 });
    store.getState().connectBlocks({ source: first, target: second, sourceHandle: null, targetHandle: null });
    store.setState({ snippets: [{ id: "s1", name: "one", sql: "SELECT 1", blockType: "query" }] });
    store.getState().updateNoteText(store.getState().addNote({ x: 900, y: 0 }), "Context first.");

    await store.getState().exportActivePage("sql");

    const script = files.get("/out/export.sql")!;
    expect(script).toContain("-- Context first.");
    expect(script.indexOf("-- First  [migration]")).toBeLessThan(script.indexOf("-- Second  [query]"));
    expect(script).toContain("SELECT (SELECT 1);");
  });

  it("tells the user when the page is empty instead of writing a file", async () => {
    store.setState({ nodes: [], edges: [] });
    pickExportFile.mockClear();
    await store.getState().exportActivePage("markdown");
    expect(pickExportFile).not.toHaveBeenCalled();
  });
});

describe("migration files", () => {
  it("writes the page's migrations as numbered files, in execution order", async () => {
    store.setState({ nodes: [], edges: [] });
    const second = store.getState().addBlock("migration", { x: 0, y: 600 });
    const first = store.getState().addBlock("migration", { x: 0, y: 0 });
    store.getState().addBlock("query", { x: 0, y: 300 });
    store.getState().renameBlock(first, "Create users");
    store.getState().renameBlock(second, "Add orders");
    store.getState().updateSql(first, "CREATE TABLE users (id int);");

    await store.getState().exportMigrationFiles();

    expect(files.get("/out/migrations/001_create_users.sql")).toBe("-- Create users\nCREATE TABLE users (id int);\n");
    expect(files.has("/out/migrations/002_add_orders.sql")).toBe(true);
  });

  it("imports a migrations folder as chained migration blocks in a zone, rollbacks left out", async () => {
    store.setState({ nodes: [], edges: [] });
    await store.getState().importMigrationFolder();

    const blocks = store.getState().nodes.filter(isSqlNode);
    expect(blocks.map((block) => [block.data.title, block.data.blockType, block.data.sql])).toEqual([
      ["Create users", "migration", "CREATE TABLE users (id int);"],
      ["Add orders", "migration", "CREATE TABLE orders (id int);"],
    ]);
    const [link] = store.getState().edges;
    expect([link.source, link.target, link.data?.kind]).toEqual([blocks[0].id, blocks[1].id, "flow"]);
    expect(blocks[1].position.y).toBeGreaterThan(blocks[0].position.y);
    const zone = store.getState().nodes.find((node) => node.id === blocks[0].parentId)!;
    expect((zone.data as { title: string }).title).toBe("Migrations · migrations");
  });
});

describe("auto-refresh", () => {
  const REFRESH_SECONDS = 5;
  const refreshCount = (sql: string) => executedSql.filter((executed) => executed === sql).length;

  it("re-runs a read-only block until told to stop", async () => {
    vi.useFakeTimers();
    try {
      const block = store.getState().addBlock("query");
      store.getState().updateSql(block, "SELECT * FROM pg_stat_activity");
      store.getState().setAutoRefresh(block, REFRESH_SECONDS);
      await vi.advanceTimersByTimeAsync(REFRESH_SECONDS * 1000 * 2);
      expect(refreshCount("SELECT * FROM pg_stat_activity")).toBe(3);
      expect(store.getState().autoRefreshSeconds[block]).toBe(REFRESH_SECONDS);

      store.getState().setAutoRefresh(block, null);
      await vi.advanceTimersByTimeAsync(REFRESH_SECONDS * 1000 * 2);
      expect(refreshCount("SELECT * FROM pg_stat_activity")).toBe(3);
      expect(store.getState().autoRefreshSeconds).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses SQL that may write", () => {
    const block = store.getState().addBlock("query");
    store.getState().updateSql(block, "DELETE FROM jobs");
    store.getState().setAutoRefresh(block, REFRESH_SECONDS);
    expect(store.getState().autoRefreshSeconds).toEqual({});
    expect(executedSql).not.toContain("DELETE FROM jobs");
  });

  it("stops after a failed run, and when the block is deleted", async () => {
    vi.useFakeTimers();
    try {
      const failing = store.getState().addBlock("query");
      store.getState().updateSql(failing, "SELECT broken");
      failingSql = "SELECT broken";
      store.getState().setAutoRefresh(failing, REFRESH_SECONDS);
      await vi.advanceTimersByTimeAsync(REFRESH_SECONDS * 1000 * 2);
      expect(refreshCount("SELECT broken")).toBe(1);

      const deleted = store.getState().addBlock("query");
      store.getState().updateSql(deleted, "SELECT 2");
      store.getState().setAutoRefresh(deleted, REFRESH_SECONDS);
      await vi.advanceTimersByTimeAsync(0);
      store.getState().deleteNodes([deleted]);
      await vi.advanceTimersByTimeAsync(REFRESH_SECONDS * 1000 * 2);
      expect(refreshCount("SELECT 2")).toBe(1);
      expect(store.getState().autoRefreshSeconds).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("migration rollback", () => {
  it("opens a draft rollback beside the migration, not linked and not run", () => {
    store.setState({ nodes: [], edges: [] });
    const migration = store.getState().addBlock("migration", { x: 0, y: 0 });
    store.getState().renameBlock(migration, "Create users");
    store.getState().updateSql(migration, "CREATE TABLE users (id int);");
    const executedBefore = executedSql.length;

    const rollbackId = store.getState().addRollbackBlock(migration)!;

    const rollback = store.getState().nodes.find((node) => node.id === rollbackId)!;
    expect((rollback.data as { title: string; sql: string }).title).toBe("Rollback · Create users");
    expect((rollback.data as { sql: string }).sql).toContain("DROP TABLE users;");
    expect(rollback.position.x).toBeGreaterThan(0);
    expect(store.getState().edges).toEqual([]);
    expect(executedSql).toHaveLength(executedBefore);
  });

  it("opens nothing when no statement can be undone", () => {
    store.setState({ nodes: [], edges: [] });
    const migration = store.getState().addBlock("migration", { x: 0, y: 0 });
    store.getState().updateSql(migration, "UPDATE users SET name = 'x';");
    expect(store.getState().addRollbackBlock(migration)).toBeNull();
    expect(store.getState().nodes).toHaveLength(1);
  });
});

describe("schema comparison", () => {
  const table = (name: string) => ({ name, kind: "table", columns: [], foreign_keys: [] });

  it("writes the differences with another database in a note", async () => {
    introspectedTables = [table("orders"), table("audit")];
    otherIntrospectedTables = [table("orders")];
    const noteId = await store.getState().compareSchemaWith({ engine: "sqlite", path: OTHER_DATABASE }, "other.db");

    const note = store.getState().nodes.find((node) => node.id === noteId)!;
    expect((note.data as { text: string }).text).toContain("Tables only here: audit");
  });

  it("only tells when both schemas are the same", async () => {
    introspectedTables = [table("orders")];
    otherIntrospectedTables = [table("orders")];
    const nodeCount = store.getState().nodes.length;
    expect(await store.getState().compareSchemaWith({ engine: "sqlite", path: OTHER_DATABASE }, "other.db")).toBeNull();
    expect(store.getState().nodes).toHaveLength(nodeCount);
  });
});

describe("schema as SQL", () => {
  it("opens every table in a script block, referenced tables first", () => {
    store.setState({
      dbSchema: [
        {
          name: "orders",
          kind: "table",
          columns: [],
          foreign_keys: [{ column: "customer_id", to_table: "customers", to_column: "id" }],
        },
        { name: "customers", kind: "table", columns: [], foreign_keys: [] },
      ],
    });
    const blockId = store.getState().addSchemaDumpBlock();

    const block = store.getState().nodes.find((node) => node.id === blockId)!.data as SqlBlockData;
    expect(block.blockType).toBe("script");
    expect(block.sql.indexOf("customers")).toBeLessThan(block.sql.indexOf("orders"));
  });

  it("opens nothing without a schema", () => {
    store.setState({ dbSchema: [] });
    expect(store.getState().addSchemaDumpBlock()).toBeNull();
  });
});

describe("schema diagram", () => {
  const customers = { name: "customers", kind: "table", columns: [], foreign_keys: [] };
  const orders = {
    name: "orders",
    kind: "table",
    columns: [],
    foreign_keys: [{ column: "customer_id", to_table: "customers", to_column: "id" }],
  };

  it("draws every table on a new page, referenced tables on the left", () => {
    store.setState({ dbSchema: [orders, customers] });
    const pageCount = store.getState().pages.length;
    store.getState().openSchemaDiagram();

    expect(store.getState().pages).toHaveLength(pageCount + 1);
    const tableNodes = store.getState().nodes.filter((node) => node.type === "table");
    const xOf = (table: string) => tableNodes.find((node) => node.data.table === table)!.position.x;
    expect(xOf("customers")).toBeLessThan(xOf("orders"));
  });

  it("draws a table once per page, and saves it without a fixed height", async () => {
    store.setState({ dbSchema: [customers] });
    const id = store.getState().addTableNode("customers");
    expect(store.getState().addTableNode("customers")).toBe(id);

    await store.getState().saveProject();
    await store.getState().openProjectByPath("/p/a.graft");
    const reopened = store.getState().nodes.find((node) => node.id === id)!;
    expect(reopened.type).toBe("table");
    expect(reopened.height).toBeUndefined();
  });

  it("says so instead of opening an empty diagram", () => {
    store.setState({ dbSchema: [] });
    const pageCount = store.getState().pages.length;
    store.getState().openSchemaDiagram();
    expect(store.getState().pages).toHaveLength(pageCount);
  });
});

describe("transactions", () => {
  it("follows the session's transaction after each run and ends it on request", async () => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "BEGIN");
    isInTransaction = true;
    await store.getState().runBlock(id);
    await vi.waitFor(() => expect(store.getState().isInTransaction).toBe(true));

    isInTransaction = false;
    await store.getState().endTransaction("rollback");
    expect(executedSql[executedSql.length - 1]).toBe("ROLLBACK");
    expect(store.getState().isInTransaction).toBe(false);
  });
});

describe("result export", () => {
  it("writes the displayed result of a block as CSV", async () => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "SELECT 1 AS x");
    await store.getState().runBlock(id);
    pickExportFile.mockResolvedValueOnce("/out/result.csv");
    await store.getState().exportResult(id, "csv");
    expect(files.get("/out/result.csv")).toBe("x\r\n1\r\n");
  });
});

describe("SQL formatting", () => {
  it("reformats a block's SQL, and leaves it alone when the formatter cannot read it", () => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "select a from t");
    store.getState().formatBlockSql(id);
    const sqlOf = () => (store.getState().nodes.find((node) => node.id === id)!.data as { sql: string }).sql;
    expect(sqlOf()).toBe("SELECT\n  a\nFROM\n  t\n");

    store.getState().updateSql(id, "select 'unterminated");
    store.getState().formatBlockSql(id);
    expect(sqlOf()).toBe("select 'unterminated");
  });
});

describe("access rights", () => {
  const server = {
    engine: "postgres" as const,
    host: "db.internal",
    port: 5432,
    database: "app",
    user: "me",
    sslMode: "prefer" as const,
    credentialId: "own-password",
  };
  const me = role("me", { is_admin: true });
  const clerk = role("clerk");
  const access = accessOf({ current_role: "me", roles: [me, clerk] });

  async function exploreServer() {
    store.setState({ connection: server, savedConnections: [], toasts: [] });
    accessAnswer = access;
    await store.getState().refreshAccess();
  }

  it("asks nothing on SQLite", async () => {
    const readsBefore = accessReads;
    await store.getState().refreshAccess();
    expect(accessReads).toBe(readsBefore);
    expect(activeAccess(store.getState())).toBeNull();
  });

  it("keeps a failed reading for the explorer, without a toast", async () => {
    await exploreServer();
    accessAnswer = new Error("permission denied");
    await store.getState().refreshAccess();
    expect(activeAccess(store.getState())).toBeNull();
    expect(activeAccessError(store.getState())).toContain("permission denied");
    expect(store.getState().toasts).toEqual([]);
  });

  it("ignores the answer about a database that is no longer explored", async () => {
    await exploreServer();
    const other = { ...server, database: "other" };
    let answer: (value: unknown) => void = () => undefined;
    accessAnswer = new Promise((resolve) => (answer = resolve));
    const reading = store.getState().refreshAccess();
    store.setState({ connection: other });
    answer(access);
    await reading;
    expect(activeAccess(store.getState())).toBeNull();
  });

  it("reads the rights again after a GRANT", async () => {
    await exploreServer();
    const readsBefore = accessReads;
    const id = store.getState().addBlock("migration");
    store.getState().updateSql(id, "GRANT SELECT ON orders TO clerk");
    await store.getState().runBlock(id);
    await vi.waitFor(() => expect(accessReads).toBeGreaterThan(readsBefore));
  });

  it("opens on the connected role by default", async () => {
    await exploreServer();
    store.getState().openAccess();
    expect(store.getState().accessSubject).toEqual({ kind: "role", id: "me" });
    store.getState().closeAccess();
  });

  it("sets another account's password without keeping it", async () => {
    await exploreServer();
    expect(await store.getState().changeRolePassword(clerk, "s3cret")).toBe(true);
    expect(passwordChanges).toMatchObject([{ password: "s3cret" }]);
    expect([...keychain.values()]).not.toContain("s3cret");
    await store.getState().saveProject();
    expect(files.get("/p/a.graft")).not.toContain("s3cret");
  });

  it("updates the keychain when it is the password Graft connects with", async () => {
    await exploreServer();
    await store.getState().changeRolePassword(me, "s3cret");
    expect(keychain.get("own-password")).toBe("s3cret");
  });

  it("keeps the keychain when the server refuses the password", async () => {
    await exploreServer();
    isPasswordRefused = true;
    expect(await store.getState().changeRolePassword(me, "s3cret")).toBe(false);
    expect(keychain.has("own-password")).toBe(false);
    expect(store.getState().toasts).toMatchObject([{ tone: "error" }]);
  });

  it("asks first on a production server", async () => {
    await exploreServer();
    store.setState({
      savedConnections: [{ id: "c1", name: "Prod", isProduction: true, connection: server, lastUsedAt: "" }],
    });
    confirmDialog.mockResolvedValueOnce(false);
    expect(await store.getState().changeRolePassword(clerk, "s3cret")).toBe(false);
    expect(passwordChanges).toEqual([]);
  });
});

describe("production servers", () => {
  const production = {
    engine: "postgres" as const,
    host: "db.internal",
    port: 5432,
    database: "app",
    user: "me",
    sslMode: "prefer" as const,
  };

  function useProductionServer() {
    store.setState({
      connection: production,
      dbStatus: "ok",
      savedConnections: [{ id: "c1", name: "Prod", isProduction: true, connection: production, lastUsedAt: "" }],
    });
  }

  it("asks before running a change, and runs nothing when the user declines", async () => {
    useProductionServer();
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "DELETE FROM users");
    confirmDialog.mockResolvedValue(false);

    expect(await store.getState().runBlock(id)).toBe(false);
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(executedSql).not.toContain("DELETE FROM users");
  });

  it("runs the change once the user confirms", async () => {
    useProductionServer();
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "DELETE FROM users");
    confirmDialog.mockResolvedValue(true);

    expect(await store.getState().runBlock(id)).toBe(true);
    expect(executedSql).toContain("DELETE FROM users");
  });

  it("runs plain reads without asking", async () => {
    useProductionServer();
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "SELECT * FROM users");

    await store.getState().runBlock(id);
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(executedSql).toContain("SELECT * FROM users");
  });

  it("asks once for a whole run", async () => {
    useProductionServer();
    for (const sql of ["UPDATE a SET x = 1", "UPDATE b SET x = 1"]) {
      store.getState().updateSql(store.getState().addBlock("query"), sql);
    }
    confirmDialog.mockResolvedValue(true);

    await store.getState().runAll();
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(executedSql).toEqual(expect.arrayContaining(["UPDATE a SET x = 1", "UPDATE b SET x = 1"]));
  });
});

describe("running a selection", () => {
  it("runs only the selected text and places its error in the whole block", async () => {
    const id = store.getState().addBlock("query");
    const sql = "SELECT 1;\nSELECT broken;";
    store.getState().updateSql(id, sql);
    failingSql = "SELECT broken;";
    failure = { message: "syntax error", position: 7 };
    const from = sql.indexOf("SELECT broken");
    await store.getState().runBlock(id, { from, to: sql.length });

    expect(executedSql[executedSql.length - 1]).toBe("SELECT broken;");
    const data = store.getState().nodes.find((node) => node.id === id)!.data as {
      errorRange: { from: number } | null;
      history: { isSelection?: boolean }[];
    };
    expect(data.errorRange?.from).toBe(from + "SELECT ".length);
    expect(data.history[0].isSelection).toBe(true);
  });
});

describe("query plan", () => {
  it("opens an EXPLAIN of the block beside it and runs only the plan", async () => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "SELECT * FROM users;");
    store.getState().explainBlock(id);
    await vi.waitFor(() => expect(executedSql).toContain("EXPLAIN QUERY PLAN SELECT * FROM users"));

    const nodes = store.getState().nodes;
    const source = nodes.find((node) => node.id === id)!;
    const plan = nodes[nodes.length - 1];
    expect(plan.data.title).toMatch(/^Plan · /);
    expect(plan.position.x).toBeGreaterThan(source.position.x);
    expect(executedSql).not.toContain("SELECT * FROM users;");
    expect(store.getState().edges.some((edge) => edge.source === id || edge.target === id)).toBe(false);
  });
});

describe("SQL errors", () => {
  const addFailingBlock = (sql: string) => {
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, sql);
    failingSql = sql;
    return id;
  };
  const blockData = (id: string) => store.getState().nodes.find((node) => node.id === id)!.data;

  it("keeps the engine's message and where it located the problem", async () => {
    const id = addFailingBlock("SELECT * FORM users");
    failure = { message: 'syntax error at or near "FORM"', position: 9 };
    await store.getState().runBlock(id);
    expect(blockData(id)).toMatchObject({
      status: "error",
      error: 'syntax error at or near "FORM"',
      errorRange: { from: 9, to: 13 },
    });
  });

  it("does not locate errors in SQL rewritten by {{snippets}}", async () => {
    store.setState({ snippets: [{ id: "s1", name: "base", sql: "SELECT 1", blockType: "query" }] });
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, "{{base}} FORM x");
    failingSql = "(SELECT 1) FORM x";
    failure = { message: "syntax error", position: 9 };
    await store.getState().runBlock(id);
    expect(blockData(id)).toMatchObject({ status: "error", errorRange: null });
  });
});

describe("database session", () => {
  it("says so when there is no query to interrupt", async () => {
    await store.getState().cancelRunningQuery();
    const lastToast = store.getState().toasts[store.getState().toasts.length - 1];
    expect(lastToast).toMatchObject({ tone: "info", message: "No query is running." });
  });

  it("closes the session when leaving the project, so no transaction stays open", async () => {
    const before = sessionResets;
    await store.getState().closeProject();
    expect(sessionResets).toBe(before + 1);
  });
});

describe("interface preferences", () => {
  it("toggles the sidebar from the View menu", () => {
    const wasVisible = store.getState().isSidebarVisible;
    store.getState().toggleSidebar();
    expect(store.getState().isSidebarVisible).toBe(!wasVisible);
    store.getState().toggleSidebar();
    expect(store.getState().isSidebarVisible).toBe(wasVisible);
  });
});

describe("query parameters", () => {
  it("binds the typed :name values instead of writing them into the SQL", async () => {
    store.getState().addBlock("query");
    const id = store.getState().nodes[0].id;
    store.getState().updateSql(id, "SELECT * FROM t WHERE id = :id OR parent = :id");
    await store.getState().runBlock(id);
    expect(store.getState().nodes[0].data.error).toBe("Give a value to :id before running.");
    expect(executedStatements).toEqual([]);

    store.getState().setParameterValue(id, "id", "7");
    await store.getState().runBlock(id);
    expect(store.getState().nodes[0].data.status).toBe("success");
    expect(executedStatements).toEqual([
      { fragments: ["SELECT * FROM t WHERE id = ", " OR parent = ", ""], values: ["7", "7"] },
    ]);
    expect(executedSql).toEqual([]);
  });
});

describe("project file changed outside Graft", () => {
  const changeOnDisk = (name: string) => writeProject("/p/a.graft", name);

  it("ignores Graft's own saves", async () => {
    store.getState().addBlock("query");
    await store.getState().saveProject();
    expect(await store.getState().checkProjectFileOnDisk()).toBe(false);
  });

  it("reloads the file without asking when nothing is unsaved", async () => {
    changeOnDisk("pulled");
    expect(await store.getState().checkProjectFileOnDisk()).toBe(true);
    expect(store.getState().projectName).toBe("pulled");
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(unsaved()).toBe(false);
  });

  it("asks before dropping unsaved changes, and keeps them when refused", async () => {
    store.getState().addBlock("query");
    changeOnDisk("pulled");
    confirmDialog.mockResolvedValueOnce(false);
    expect(await store.getState().checkProjectFileOnDisk()).toBe(false);
    expect(store.getState().nodes).toHaveLength(1);

    // Kept on purpose: the next save writes the open version without asking again.
    await store.getState().saveProject();
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(JSON.parse(files.get("/p/a.graft")!).name).toBe("a");
  });

  it("merges blocks Claude added to the file, keeping unsaved edits and without asking", async () => {
    const mineId = store.getState().addBlock("query");
    await store.getState().saveProject();
    store.getState().updateSql(mineId, "SELECT 'my unsaved edit'");

    // graft-mcp rewrites the file: a new block, keys in its own order.
    const file = JSON.parse(files.get("/p/a.graft")!);
    file.pages[0].nodes.push({
      data: { sql: "CREATE INDEX i ON t (c);", blockType: "migration", title: "Index from Claude" },
      position: { y: 400, x: 0 },
      type: "sqlBlock",
      id: "block-claude-1",
    });
    files.set("/p/a.graft", JSON.stringify(file, null, 2));

    expect(await store.getState().checkProjectFileOnDisk()).toBe(true);
    expect(confirmDialog).not.toHaveBeenCalled();
    const sqls = store.getState().nodes.map((node) => node.data.sql);
    expect(sqls).toEqual(["SELECT 'my unsaved edit'", "CREATE INDEX i ON t (c);"]);
    expect(unsaved()).toBe(true);

    await store.getState().saveProject();
    const saved = JSON.parse(files.get("/p/a.graft")!);
    expect(saved.pages[0].nodes.map((node: { id: string }) => node.id)).toEqual([mineId, "block-claude-1"]);
  });

  it("checks before saving, so a save never overwrites an outside change unseen", async () => {
    store.getState().addBlock("query");
    changeOnDisk("pulled");
    confirmDialog.mockResolvedValueOnce(true);
    await store.getState().saveProject();
    expect(store.getState().projectName).toBe("pulled");
    expect(store.getState().nodes).toHaveLength(0);
    expect(JSON.parse(files.get("/p/a.graft")!).name).toBe("pulled");
  });
});

describe("several databases in one project", () => {
  const REPORTING_DATABASE = "/tmp/reporting.db";

  beforeEach(() => {
    existingDatabases.add(REPORTING_DATABASE);
    introspectedTables = [{ name: "users", kind: "table", columns: [], foreign_keys: [] }];
  });

  async function addReportingDatabase() {
    const id = await store.getState().addDatabase("Reporting", { engine: "sqlite", path: REPORTING_DATABASE }, null);
    expect(id).not.toBeNull();
    return id!;
  }

  it("runs a block on its own database, and new blocks on the explored one", async () => {
    await store.getState().refreshSchema();
    const mainBlockId = store.getState().addBlock("query");
    const reportingId = await addReportingDatabase();
    expect(store.getState().activeDatabaseId).toBe(reportingId);
    const reportingBlockId = store.getState().addBlock("query");
    expect(store.getState().nodes.find((node) => node.id === reportingBlockId)?.data.databaseId).toBe(reportingId);

    await store.getState().runBlock(mainBlockId);
    await store.getState().runBlock(reportingBlockId);
    expect(executedOn).toEqual([
      { engine: "sqlite", path: "/tmp/x.db" },
      { engine: "sqlite", path: REPORTING_DATABASE },
    ]);
  });

  it("saves the databases and the main schema, whichever is explored, and reopens them", async () => {
    await store.getState().refreshSchema();
    const reportingId = await addReportingDatabase();
    const blockId = store.getState().addBlock("query");
    await store.getState().saveProject();

    const saved = JSON.parse(files.get("/p/a.graft")!);
    expect(saved.databases).toEqual([
      { id: reportingId, name: "Reporting", connection: { engine: "sqlite", path: REPORTING_DATABASE } },
    ]);
    expect(saved.dbSchema.map((table: { name: string }) => table.name)).toEqual(["users"]);

    confirmDialog.mockResolvedValue(true);
    await store.getState().openProjectByPath("/p/b.graft");
    await store.getState().openProjectByPath("/p/a.graft");
    expect(store.getState().addedDatabases.map((database) => database.name)).toEqual(["Reporting"]);
    expect(store.getState().activeDatabaseId).toBeNull();
    expect(store.getState().nodes.find((node) => node.id === blockId)?.data.databaseId).toBe(reportingId);
  });

  it("moves an added database elsewhere, its blocks and password with it", async () => {
    const reportingId = await addReportingDatabase();
    const blockId = store.getState().addBlock("query");
    await store.getState().exploreDatabase(null);
    const resetsBefore = sessionResets;
    const server = {
      engine: "postgres" as const,
      host: "db",
      port: 5432,
      database: "reporting",
      user: "ana",
      sslMode: "prefer" as const,
    };

    expect(await store.getState().changeDatabaseConnection(reportingId, server, "secret")).toBe(true);
    const moved = store.getState().addedDatabases[0];
    expect(moved).toMatchObject({ id: reportingId, name: "Reporting", connection: server });
    expect(keychain.get(moved.connection.engine === "postgres" ? moved.connection.credentialId! : "")).toBe("secret");
    expect(sessionResets).toBe(resetsBefore + 1);
    expect(store.getState().activeDatabaseId).toBe(reportingId);

    await store.getState().runBlock(blockId);
    expect(executedOn[executedOn.length - 1]).toMatchObject(server);
  });

  it("never runs a block of a removed database on another one", async () => {
    const reportingId = await addReportingDatabase();
    const blockId = store.getState().addBlock("query");
    confirmDialog.mockResolvedValueOnce(true);
    await store.getState().removeDatabase(reportingId);
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(store.getState().activeDatabaseId).toBeNull();

    expect(await store.getState().runBlock(blockId)).toBe(false);
    expect(executedSql).toEqual([]);
    expect(store.getState().nodes[0].data.error).toMatch(/removed from the project/);

    store.getState().setBlockDatabase(blockId, null);
    expect(await store.getState().runBlock(blockId)).toBe(true);
  });

  it("keeps the database when its removal is refused", async () => {
    const reportingId = await addReportingDatabase();
    store.getState().addBlock("query");
    await store.getState().removeDatabase(reportingId);
    expect(store.getState().addedDatabases).toHaveLength(1);
  });

  it("refuses to run on a SQLite file that vanished, even when not explored", async () => {
    await addReportingDatabase();
    const blockId = store.getState().addBlock("query");
    await store.getState().exploreDatabase(null);
    existingDatabases.delete(REPORTING_DATABASE);

    expect(await store.getState().runBlock(blockId)).toBe(false);
    expect(executedSql).toEqual([]);
  });

  it("does not merge blocks of different databases", async () => {
    store.getState().addBlock("query");
    await addReportingDatabase();
    store.getState().addBlock("query");
    store.setState({ nodes: store.getState().nodes.map((node) => ({ ...node, selected: true })) });
    store.getState().mergeSelectedBlocks();
    expect(store.getState().nodes).toHaveLength(2);
  });

  it("reports and ends open transactions on every database", async () => {
    await addReportingDatabase();
    isInTransaction = true;
    await store.getState().refreshTransactionState();
    expect(store.getState().openTransactionDatabaseIds).toHaveLength(2);

    await store.getState().endTransaction("commit");
    expect(executedSql).toEqual(["COMMIT", "COMMIT"]);
    expect(executedOn).toEqual([
      { engine: "sqlite", path: "/tmp/x.db" },
      { engine: "sqlite", path: REPORTING_DATABASE },
    ]);
    isInTransaction = false;
  });
});

describe("editing the rows of a result", () => {
  const people = table("people", [col("id", "INTEGER", true), col("name")]);
  const dataOf = (id: string) => store.getState().nodes.find((node) => node.id === id)!.data as SqlBlockData;
  const pendingOn = (id: string) => totalRowEdits(dataOf(id).rowEdits);
  const rename = (id: string, name: string, rowIndex = 0) =>
    store.getState().editRows(id, (edits, rows) => setCell(edits, rowIndex, 1, name, rows));

  function putInNewZone(blockId: string): string {
    store.getState().addGroup({ x: 0, y: 0 });
    const zoneId = store.getState().nodes.find((node) => node.type === "group")!.id;
    store.getState().reparentNode(blockId, zoneId, { x: 20, y: 40 });
    return zoneId;
  }

  /** A block showing the two people, the first one renamed. */
  async function editedPeople(): Promise<string> {
    store.setState({ dbSchema: [people] });
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, PEOPLE_QUERY);
    await store.getState().runBlock(id);
    rename(id, "Eve");
    executedSql.length = 0;
    return id;
  }

  it("runs nothing and keeps the changes out of the file", async () => {
    const id = await editedPeople();
    expect(pendingOn(id)).toBe(1);
    expect(executedSql).toEqual([]);
    await store.getState().saveProject();
    expect(files.get("/p/a.graft")).not.toContain("Eve");
    expect(unsaved()).toBe(false);
  });

  it("asks once before any run that replaces edited rows", async () => {
    const id = await editedPeople();
    const other = store.getState().addBlock("query");
    store.getState().updateSql(other, "SELECT 1");
    store.getState().connectBlocks({ source: id, target: other, sourceHandle: null, targetHandle: null });
    const zoneId = putInNewZone(id);
    const launches = [
      () => store.getState().runBlock(id),
      () => store.getState().runChain(id),
      () => store.getState().runUpTo(other),
      () => store.getState().runAll(),
      () => store.getState().runZone(zoneId),
    ];
    for (const launch of launches) {
      confirmDialog.mockClear();
      await launch();
      expect(confirmDialog).toHaveBeenCalledTimes(1);
    }
    expect(executedSql).toEqual([]);
    expect(pendingOn(id)).toBe(1);
    expect(dataOf(id).status).toBe("success");

    confirmDialog.mockResolvedValue(true);
    await store.getState().runBlock(id);
    expect(executedSql).toEqual([PEOPLE_QUERY]);
    expect(pendingOn(id)).toBe(0);
  });

  it("asks for the changes of a separate result block too", async () => {
    store.setState({ dbSchema: [people] });
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, PEOPLE_QUERY);
    store.getState().setResultInSeparateBlock(id, true);
    await store.getState().runBlock(id);
    const resultId = dataOf(id).linkedResultId!;
    rename(resultId, "Eve");
    await store.getState().runBlock(id);
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(pendingOn(resultId)).toBe(1);
  });

  it("holds auto-refresh back while a cell is open or changes are pending", async () => {
    const id = await editedPeople();
    vi.useFakeTimers();
    try {
      store.getState().setAutoRefresh(id, 5);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(executedSql).toEqual([]);
      expect(confirmDialog).not.toHaveBeenCalled();

      store.getState().openCell({ holderId: id, rowKey: 0, columnIndex: 1 });
      rename(id, "Ada");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(executedSql).toEqual([]);

      store.getState().closeCell(id);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(executedSql).toEqual([PEOPLE_QUERY]);
      store.getState().setAutoRefresh(id, null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes one block that follows the table, then reads the rows again once it ran", async () => {
    const id = await editedPeople();
    const reviewId = store.getState().reviewRowEdits(id)!;
    rename(id, "Flo", 1);
    expect(dataOf(reviewId).sql).toContain(`SET "name" = 'Flo' WHERE "id" = 2;`);
    expect(store.getState().reviewRowEdits(id)).toBe(reviewId);
    expect(executedSql).toEqual([]);

    const { sql } = dataOf(reviewId);
    await store.getState().runBlock(reviewId);
    expect(appliedRowChanges.map((statements) => statements.join(""))).toEqual([sql]);
    expect(appliedRowChanges[0]).toHaveLength(4);
    expect(executedSql).toEqual([sql, PEOPLE_QUERY]);
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(pendingOn(id)).toBe(0);
  });

  it("keeps the changes when their script fails", async () => {
    const id = await editedPeople();
    const reviewId = store.getState().reviewRowEdits(id)!;
    failingSql = dataOf(reviewId).sql;
    await store.getState().runBlock(reviewId);
    expect(pendingOn(id)).toBe(1);
    expect(executedSql).not.toContain(PEOPLE_QUERY);
  });

  it("never overwrites a review block edited by hand, nor trusts it with the changes", async () => {
    const id = await editedPeople();
    const reviewId = store.getState().reviewRowEdits(id)!;
    store.getState().updateSql(reviewId, "SELECT 'mine'");
    await store.getState().runBlock(reviewId);
    expect(pendingOn(id)).toBe(1);

    rename(id, "Flo", 1);
    expect(dataOf(reviewId).sql).toBe("SELECT 'mine'");
    expect(store.getState().reviewRowEdits(id)).not.toBe(reviewId);
  });

  it("asks before discarding every change, and before leaving the project or deleting the page", async () => {
    const id = await editedPeople();
    await store.getState().saveProject();
    await store.getState().discardRowEdits(id);
    await store.getState().openProjectByPath("/p/b.graft");
    store.getState().addPage();
    const editedPageId = store.getState().pages[0].id;
    await store.getState().deletePage(editedPageId);
    expect(confirmDialog).toHaveBeenCalledTimes(3);
    expect(store.getState().projectName).toBe("a");

    store.getState().switchPage(editedPageId);
    expect(pendingOn(id)).toBe(1);
    confirmDialog.mockResolvedValue(true);
    await store.getState().discardRowEdits(id);
    expect(pendingOn(id)).toBe(0);
  });

  /** The block reviewing one change, as launched blocks are found again later. */
  async function reviewedChange() {
    const id = await editedPeople();
    const reviewId = store.getState().reviewRowEdits(id)!;
    return { id, reviewId, sql: dataOf(reviewId).sql };
  }

  it("leaves row changes out of every grouped launch, before and after they are applied", async () => {
    const { id, reviewId, sql } = await reviewedChange();
    const other = store.getState().addBlock("query");
    store.getState().updateSql(other, "SELECT 1");
    store.getState().connectBlocks({ source: reviewId, target: other, sourceHandle: null, targetHandle: null });
    const zoneId = putInNewZone(reviewId);
    const launches = [
      () => store.getState().runChain(reviewId),
      () => store.getState().runUpTo(other),
      () => store.getState().runAll(),
      () => store.getState().runZone(zoneId),
    ];
    confirmDialog.mockResolvedValue(true);
    for (const launch of launches) await launch();
    expect(appliedRowChanges).toEqual([]);

    store.getState().updateSql(id, PEOPLE_QUERY);
    rename(id, "Eve");
    const secondReviewId = store.getState().reviewRowEdits(id)!;
    await store.getState().runBlock(secondReviewId);
    expect(appliedRowChanges).toHaveLength(1);
    for (const launch of launches) await launch();
    expect(appliedRowChanges).toHaveLength(1);
    expect(dataOf(secondReviewId).sql).toBe(sql);
  });

  it("asks before applying the same changes again, also in the project reopened", async () => {
    const { reviewId, sql } = await reviewedChange();
    await store.getState().runBlock(reviewId);
    expect(dataOf(reviewId).rowChanges?.appliedAt).toBeDefined();
    await store.getState().runBlock(reviewId, { from: 0, to: sql.length });
    expect(confirmDialog).toHaveBeenCalledWith("Apply these changes again?", expect.anything(), "Apply again");

    await store.getState().saveProject();
    await store.getState().openProjectByPath("/p/a.graft");
    confirmDialog.mockClear();
    await store.getState().runBlock(reviewId);
    await store.getState().runAll();
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(appliedRowChanges).toHaveLength(1);
    expect(dataOf(reviewId).sql).toBe(sql);
  });

  it("asks before applying a copy of row changes, or changes no table holds any more", async () => {
    const { id, reviewId } = await reviewedChange();
    store.getState().duplicateBlock(reviewId);
    const copyId = store.getState().nodes[store.getState().nodes.length - 1].id;
    await store.getState().runBlock(copyId);
    store.getState().deleteNodes([id]);
    await store.getState().runBlock(reviewId);
    expect(confirmDialog.mock.calls.map((call: unknown[]) => call[0])).toEqual(["Apply these changes?", "Apply these changes?"]);
    expect(appliedRowChanges).toEqual([]);
  });

  it("empties the review block once the loss of its changes is accepted", async () => {
    const { id, reviewId, sql } = await reviewedChange();
    confirmDialog.mockResolvedValue(true);
    await store.getState().runAll();
    expect(pendingOn(id)).toBe(0);
    expect(dataOf(reviewId).sql).toBe(NO_CHANGES_SQL);
    await store.getState().runBlock(reviewId);
    expect(appliedRowChanges).toEqual([]);
    expect(executedSql).not.toContain(sql);
  });

  it("empties a review block moved to another page too", async () => {
    const { id, reviewId } = await reviewedChange();
    const [firstPage] = store.getState().pages;
    store.getState().addPage();
    const secondPageId = store.getState().activePageId;
    store.getState().switchPage(firstPage.id);
    store.getState().moveBlockToPage(reviewId, secondPageId);
    confirmDialog.mockResolvedValue(true);
    await store.getState().runBlock(id);
    store.getState().switchPage(secondPageId);
    expect(dataOf(reviewId).sql).toBe(NO_CHANGES_SQL);
  });

  it("keeps SQL edited by hand when its changes are given up, and asks before running it", async () => {
    const { id, reviewId, sql } = await reviewedChange();
    const ownSql = sql.replace("'Eve'", "'Eva'");
    store.getState().updateSql(reviewId, ownSql);
    confirmDialog.mockResolvedValue(true);
    await store.getState().runBlock(id);
    expect(dataOf(reviewId).sql).toBe(ownSql);

    confirmDialog.mockClear();
    await store.getState().runAll();
    expect(executedSql).not.toContain(ownSql);
    await store.getState().runBlock(reviewId);
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(transactionScripts).toContain(ownSql);
  });

  it("names the pending changes when their database is removed, then forgets them", async () => {
    existingDatabases.add(OTHER_DATABASE);
    otherIntrospectedTables = [people];
    const databaseId = (await store.getState().addDatabase("other", { engine: "sqlite", path: OTHER_DATABASE }, null))!;
    const id = store.getState().addBlock("query");
    store.getState().updateSql(id, PEOPLE_QUERY);
    await store.getState().runBlock(id);
    rename(id, "Eve");
    const reviewId = store.getState().reviewRowEdits(id)!;
    await store.getState().removeDatabase(databaseId);
    expect((confirmDialog.mock.calls[0] as unknown[])[1]).toContain("There is 1 change not applied to the database.");
    expect(pendingOn(id)).toBe(1);

    confirmDialog.mockResolvedValue(true);
    await store.getState().removeDatabase(databaseId);
    expect(pendingOn(id)).toBe(0);
    expect(dataOf(reviewId).sql).toBe(NO_CHANGES_SQL);
    existingDatabases.delete(OTHER_DATABASE);
  });

  describe("when a database moves", () => {
    const SERVER = {
      engine: "postgres" as const,
      host: "staging",
      port: 5432,
      database: "shop",
      user: "ana",
      sslMode: "prefer" as const,
    };
    const PRODUCTION = { ...SERVER, host: "production" };

    /** Each kind of project database, with how its connection changes. */
    const MOVES = [
      {
        kind: "main",
        connect: async () => {
          await store.getState().changeConnection(SERVER, "secret");
          return null;
        },
        change: (_: string | null, connection: DbConnection, password: string | null) =>
          store.getState().changeConnection(connection, password),
        connectionOf: () => store.getState().connection,
      },
      {
        kind: "added",
        connect: () => store.getState().addDatabase("shop", SERVER, "secret"),
        change: (id: string | null, connection: DbConnection, password: string | null) =>
          store.getState().changeDatabaseConnection(id!, connection, password),
        connectionOf: () => store.getState().addedDatabases[0].connection,
      },
    ];

    /** The one change reviewed, on the database `connect` leads to. */
    async function reviewedOn({ connect }: (typeof MOVES)[number]) {
      introspectedTables = [people];
      const databaseId = await connect();
      const reviewed = await reviewedChange();
      confirmDialog.mockClear();
      return { databaseId, ...reviewed };
    }

    it.each(MOVES)("asks before the $kind one loses its pending changes, and keeps all when refused", async (move) => {
      const { databaseId, id, reviewId, sql } = await reviewedOn(move);
      await move.change(databaseId, PRODUCTION, null);
      expect(confirmDialog).toHaveBeenCalledTimes(1);
      expect((confirmDialog.mock.calls[0] as unknown[])[1]).toContain("There is 1 change not applied to the database.");
      expect(move.connectionOf()).toMatchObject(SERVER);
      expect(pendingOn(id)).toBe(1);
      expect(dataOf(reviewId).sql).toBe(sql);
    });

    it.each(MOVES)("never writes the changes of the $kind one to its new place", async (move) => {
      const { databaseId, id, reviewId } = await reviewedOn(move);
      confirmDialog.mockResolvedValue(true);
      await move.change(databaseId, PRODUCTION, null);
      expect(move.connectionOf()).toMatchObject(PRODUCTION);
      expect(pendingOn(id)).toBe(0);
      expect(dataOf(reviewId).sql).toBe(NO_CHANGES_SQL);
      await store.getState().runBlock(reviewId);
      expect(appliedRowChanges).toEqual([]);

      const rowTarget = () => rowTargetOf(store.getState(), dataOf(id).result!);
      expect(rowTarget()).toMatchObject({ ok: false, reason: expect.stringContaining("staging") });
      await store.getState().runBlock(id);
      expect(rowTarget().ok).toBe(true);
    });

    it.each(MOVES)("keeps the changes of the $kind one when only its password or TLS changes", async (move) => {
      const { databaseId, id, reviewId, sql } = await reviewedOn(move);
      await move.change(databaseId, { ...SERVER, sslMode: "require" }, "new secret");
      expect(confirmDialog).not.toHaveBeenCalled();
      expect(move.connectionOf()).toMatchObject({ sslMode: "require" });
      expect(pendingOn(id)).toBe(1);
      await store.getState().runBlock(reviewId);
      expect(confirmDialog).not.toHaveBeenCalled();
      expect(appliedRowChanges.map((statements) => statements.join(""))).toEqual([sql]);
    });
  });

  it("asks before relinking the project to another SQLite file", async () => {
    const { id } = await reviewedChange();
    await store.getState().changeConnection({ engine: "sqlite", path: OTHER_DATABASE }, null);
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(store.getState().connection).not.toMatchObject({ path: OTHER_DATABASE });
    expect(pendingOn(id)).toBe(1);
  });

  it("names the database row changes are about to be written to", async () => {
    const { reviewId } = await reviewedChange();
    await store.getState().saveProject();
    confirmDialog.mockResolvedValueOnce(true);
    await store.getState().openProjectByPath("/p/a.graft");
    await store.getState().changeConnection({ engine: "sqlite", path: OTHER_DATABASE }, null);
    confirmDialog.mockClear();
    await store.getState().runBlock(reviewId);
    expect(confirmDialog).toHaveBeenCalledWith(
      "Apply these changes?",
      expect.stringContaining(OTHER_DATABASE),
      "Apply",
    );
    expect(appliedRowChanges).toEqual([]);
  });

  it("asks before a review block pointed at another database writes there, and keeps the changes pending", async () => {
    existingDatabases.add(OTHER_DATABASE);
    const { id, reviewId } = await reviewedChange();
    const databaseId = (await store.getState().addDatabase("other", { engine: "sqlite", path: OTHER_DATABASE }, null))!;
    await store.getState().setBlockDatabase(reviewId, databaseId);
    await store.getState().runBlock(reviewId);
    expect(confirmDialog).toHaveBeenCalledWith(
      "Apply these changes to another database?",
      expect.stringContaining(OTHER_DATABASE),
      "Apply",
    );
    expect(appliedRowChanges).toEqual([]);

    confirmDialog.mockResolvedValue(true);
    await store.getState().runBlock(reviewId);
    expect(appliedRowChanges).toHaveLength(1);
    expect(pendingOn(id)).toBe(1);
    existingDatabases.delete(OTHER_DATABASE);
  });

  it("counts the changes to lose in good English", async () => {
    const id = await editedPeople();
    await store.getState().discardRowEdits(id);
    rename(id, "Flo", 1);
    await store.getState().discardRowEdits(id);
    const messages = confirmDialog.mock.calls.map((call: unknown[]) => call[1]);
    expect(messages[0]).toContain("There is 1 change ");
    expect(messages[1]).toContain("There are 2 changes ");
  });

  it("neither splits nor merges row changes", async () => {
    const { id, reviewId, sql } = await reviewedChange();
    store.getState().splitBlockIntoStatements(reviewId);
    store.setState({
      nodes: store.getState().nodes.map((node) => ({ ...node, selected: [id, reviewId].includes(node.id) })),
    });
    store.getState().mergeSelectedBlocks();
    expect(store.getState().nodes).toHaveLength(2);
    expect(dataOf(reviewId).sql).toBe(sql);
  });

  it("gives a deleted block back with its changes, and copies it without them", async () => {
    vi.useFakeTimers();
    try {
      const id = await editedPeople();
      store.getState().duplicateBlock(id);
      const copy = store.getState().nodes.find((node) => isSqlNode(node) && node.id !== id)!;
      expect(pendingOn(copy.id)).toBe(0);
      await vi.advanceTimersByTimeAsync(CANVAS_STEP_DELAY_MS * 2);
      store.getState().deleteNodes([id]);
      await vi.advanceTimersByTimeAsync(CANVAS_STEP_DELAY_MS * 2);
      store.getState().undoCanvasChange();
      expect(pendingOn(id)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Claude's writes", () => {
  const SERVER: DbConnection = {
    engine: "postgres",
    host: "db",
    port: 5432,
    database: "app",
    user: "me",
    sslMode: "prefer",
  };
  const PROJECT = "/p/a.graft";
  const TRACE_SQL = "UPDATE t SET a = 1 WHERE id = 1";

  /** graft-mcp adds or completes the record of a run in the project file. */
  function writeTrace(outcome: "running" | "applied", label = "UPDATE") {
    const file = JSON.parse(files.get(PROJECT)!);
    const claudeRun = {
      outcome,
      startedAt: Date.now(),
      database: "Main (x.db)",
      sqlFingerprint: fingerprintSql(TRACE_SQL),
      statements: [{ label, ...(outcome === "applied" ? { rowsAffected: 1 } : {}) }],
    };
    const data = { title: "Claude: UPDATE", blockType: "script", sql: TRACE_SQL, claudeRun };
    const others = file.pages[0].nodes.filter((node: { id: string }) => node.id !== "trace");
    file.pages[0].nodes = [...others, { id: "trace", type: "sqlBlock", position: { x: 0, y: 0 }, data }];
    files.set(PROJECT, JSON.stringify(file));
  }
  const traceData = () => store.getState().nodes.find((node) => node.id === "trace")?.data as SqlBlockData;

  it("are off until allowed after a warning, then off again", async () => {
    await store.getState().refreshClaudeAccess();
    expect(store.getState().claudeWriteAccess.isAllowed).toBe(false);
    await store.getState().setClaudeWrites(true);
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(claudeGrants.has(PROJECT)).toBe(false);

    confirmDialog.mockResolvedValueOnce(true);
    await store.getState().setClaudeWrites(true);
    expect(store.getState().claudeWriteAccess).toMatchObject({ isAllowed: true, covered: [true] });
    await store.getState().setClaudeWrites(false);
    expect(store.getState().claudeWriteAccess.isAllowed).toBe(false);
  });

  it("include a database the user adds, not one the file came to name", async () => {
    confirmDialog.mockResolvedValueOnce(true);
    await store.getState().setClaudeWrites(true);
    await store.getState().addDatabase("Reporting", SERVER, null);
    expect(store.getState().claudeWriteAccess.covered).toEqual([true, true]);

    await store.getState().saveProject();
    writeProject(PROJECT, "a", { dbPath: "/tmp/elsewhere.db" });
    await store.getState().openProjectByPath(PROJECT);
    await store.getState().refreshClaudeAccess();
    expect(store.getState().claudeWriteAccess).toMatchObject({ isAllowed: true, covered: [false] });
  });

  it("are told the production marks, which only leave on purpose", async () => {
    store.setState({ savedConnections: [{ id: "c", connection: SERVER, lastUsedAt: "" }] });
    await store.getState().setSavedConnectionProduction("c", true);
    expect(productionServers).toEqual([SERVER]);

    await store.getState().forgetSavedConnection("c");
    expect(store.getState().savedConnections).toHaveLength(1);

    // The webview lost its list: the mark comes back from the backend.
    store.setState({ savedConnections: [] });
    await store.getState().syncProductionMarks();
    expect(store.getState().savedConnections).toMatchObject([{ connection: SERVER, isProduction: true }]);
    confirmDialog.mockResolvedValueOnce(true);
    await store.getState().forgetSavedConnection(store.getState().savedConnections[0].id);
    expect(productionServers).toEqual([]);
  });

  it("are announced without the other databases of a production server", async () => {
    productionServers = [SERVER];
    confirmDialog.mockResolvedValueOnce(true);
    await store.getState().setClaudeWrites(true);
    await store.getState().addDatabase("Other", { ...SERVER, database: "other", user: "someone" }, null);
    expect(store.getState().claudeWriteAccess.productionServers).toEqual([null, SERVER]);
    expect(store.getState().toasts.map((toast) => toast.message).join()).not.toContain("Claude can change someone@");

    await store.getState().setClaudeWrites(true);
    const [, warning] = confirmDialog.mock.lastCall as unknown as string[];
    expect(warning).toContain("On a server marked as production, never changed by Claude: Other");

    const { claudeWriteAccess } = store.getState();
    expect(canClaudeWrite(claudeWriteAccess)).toBe(true);
    expect(canClaudeWrite({ ...claudeWriteAccess, productionServers: [SERVER, SERVER] })).toBe(false);
    expect(canClaudeWrite({ ...claudeWriteAccess, isAllowed: false })).toBe(false);
  });

  it("are never overwritten by a save that crosses them", async () => {
    await store.getState().saveProject();
    store.getState().addBlock("query");
    invoke.mockImplementationOnce(async () => {
      const contents = files.get(PROJECT);
      writeTrace("applied"); // Right after the check that precedes the save.
      return contents;
    });
    await store.getState().saveProject();
    expect(traceData().claudeRun?.outcome).toBe("applied");
    await store.getState().saveProject();
    expect(JSON.parse(files.get(PROJECT)!).pages[0].nodes).toHaveLength(2);
  });

  it("stay on record when the user undoes their own edits", async () => {
    vi.useFakeTimers();
    try {
      const mineId = store.getState().addBlock("query", { x: 0, y: 0 });
      vi.advanceTimersByTime(CANVAS_STEP_DELAY_MS);
      await store.getState().saveProject();
      writeTrace("applied");
      await store.getState().checkProjectFileOnDisk();
      vi.advanceTimersByTime(CANVAS_STEP_DELAY_MS);
      store.getState().undoCanvasChange();
      expect(store.getState().nodes.map((node) => node.id)).toEqual(["trace"]);
      store.getState().redoCanvasChange();
      expect(store.getState().nodes.map((node) => node.id)).toEqual([mineId, "trace"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stay on record when the user keeps the open version", async () => {
    await store.getState().saveProject();
    store.getState().addBlock("query");
    writeTrace("applied");
    files.set(PROJECT, files.get(PROJECT)!.replace('"name":"a"', '"name":"pulled"'));
    await store.getState().saveProject();
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(files.get(PROJECT)!);
    expect(saved.name).toBe("a");
    expect(saved.pages[0].nodes.map((node: { id: string }) => node.id)).toContain("trace");
  });

  it("refresh the schema once per burst, and only when they change it", async () => {
    await store.getState().saveProject();
    vi.useFakeTimers();
    const refreshes = () => invoke.mock.calls.filter(([command]) => command === "introspect_schema").length;
    try {
      const before = refreshes();
      const burst = async (label: string) => {
        for (const outcome of ["running", "applied", "running", "applied"] as const) {
          writeTrace(outcome, label);
          await store.getState().checkProjectFileOnDisk();
        }
        await vi.advanceTimersByTimeAsync(1000);
      };
      await burst("UPDATE");
      expect(refreshes()).toBe(before);
      await burst("CREATE TABLE");
      expect(refreshes()).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("show on the open canvas, even when the outcome lands during a check", async () => {
    const mineId = store.getState().addBlock("query");
    await store.getState().saveProject();
    store.getState().updateSql(mineId, "SELECT 'unsaved'");
    writeTrace("running");
    const firstCheck = store.getState().checkProjectFileOnDisk();
    const secondCheck = firstCheck.then(() => writeTrace("applied"));
    await secondCheck;
    await store.getState().checkProjectFileOnDisk();
    expect(traceData().claudeRun?.outcome).toBe("applied");
    expect(store.getState().nodes[0].data.sql).toBe("SELECT 'unsaved'");
    expect(store.getState().toasts.map((toast) => toast.message)).toContain("Claude changed Main (x.db).");

    await store.getState().saveProject();
    expect(files.get(PROJECT)).toContain('"outcome": "applied"');
  });

  it("are left out of Run all, and run again only when asked twice", async () => {
    store.getState().addBlock("query");
    await store.getState().saveProject();
    writeTrace("applied");
    await store.getState().checkProjectFileOnDisk();
    await store.getState().runAll();
    expect(executedSql).not.toContain(TRACE_SQL);
    expect(executedSql).toHaveLength(1);

    expect(await store.getState().runBlock("trace")).toBe(false);
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(executedSql).not.toContain(TRACE_SQL);

    store.getState().duplicateBlock("trace");
    const copy = store.getState().nodes[store.getState().nodes.length - 1];
    expect(copy.data.claudeRun).toBeUndefined();
  });
});
