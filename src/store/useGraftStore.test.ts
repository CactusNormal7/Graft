import { beforeEach, describe, expect, it, vi } from "vitest";

// The store talks to the backend through Tauri IPC and native dialogs: replace
// both with in-memory fakes.
const files = new Map<string, string>();
const existingDatabases = new Set<string>(["/tmp/x.db"]);
const executedSql: string[] = [];
let failingSql: string | null = null;

const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
  switch (command) {
    case "load_notebook":
      return files.get(args!.path as string);
    case "save_notebook":
      files.set(args!.path as string, args!.contents as string);
      return null;
    case "path_exists":
      return existingDatabases.has(args!.path as string);
    case "introspect_schema":
      return [];
    case "execute_sql": {
      const sql = args!.sql as string;
      executedSql.push(sql);
      if (sql === failingSql) throw new Error("boom");
      return { columns: ["x"], rows: [[1]], rows_affected: 0, elapsed_ms: 1 };
    }
  }
  throw new Error(`unexpected command ${command}`);
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const confirmDialog = vi.fn(async () => false);
vi.mock("../native", () => ({
  confirmDialog,
  pickExportFile: vi.fn(),
  pickImportFile: vi.fn(),
  pickProjectFile: vi.fn(),
  pickSqliteFile: vi.fn(),
  setUnsavedChanges: vi.fn(async () => undefined),
}));

const { useGraftStore, hasUnsavedChanges } = await import("./useGraftStore");
const store = useGraftStore;
const unsaved = () => hasUnsavedChanges(store.getState());

function writeProject(path: string, name: string, extra: Record<string, unknown> = {}) {
  files.set(
    path,
    JSON.stringify({ version: 5, name, dbType: "sqlite", dbPath: "/tmp/x.db", pages: [], ...extra }),
  );
}

beforeEach(async () => {
  files.clear();
  executedSql.length = 0;
  failingSql = null;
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
