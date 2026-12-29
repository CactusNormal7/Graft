import { describe, expect, it } from "vitest";
import type { NotebookFile, NotebookNode } from "../types";
import { isDeepEqual, keepClaudeRuns, mergeExternalBlocks, type MergeNode } from "./externalMerge";

function block(id: string, sql: string, title = id): NotebookNode {
  return { id, type: "sqlBlock", position: { x: 0, y: 0 }, data: { title, blockType: "query", sql } } as NotebookNode;
}

function file(nodes: NotebookNode[], extra: Partial<NotebookFile> = {}): NotebookFile {
  return {
    version: 8,
    name: "app",
    pages: [{ id: "page-1", name: "Page 1", nodes, edges: [] }],
    ...extra,
  } as NotebookFile;
}

const toNode = (node: NotebookNode): MergeNode => ({ id: node.id, type: node.type, data: node.data });
const mine = (nodes: NotebookNode[]) => [{ id: "page-1", nodes: nodes.map(toNode) }];
const sqlOf = (pages: { nodes: MergeNode[] }[] | null) =>
  pages?.[0].nodes.map((node) => (node.data as { sql: string }).sql);

describe("mergeExternalBlocks", () => {
  const base = file([block("a", "SELECT 1"), block("b", "SELECT 2")]);

  it("adds Claude's new block and keeps my unsaved edit", () => {
    const theirs = file([block("a", "SELECT 1"), block("b", "SELECT 2"), block("c", "SELECT 3")]);
    const myEdit = mine([block("a", "SELECT 1 -- mine"), block("b", "SELECT 2")]);
    expect(sqlOf(mergeExternalBlocks(base, theirs, myEdit, toNode))).toEqual([
      "SELECT 1 -- mine",
      "SELECT 2",
      "SELECT 3",
    ]);
  });

  it("applies Claude's edit to a block I left alone, keeping its other data", () => {
    const theirs = file([block("a", "SELECT 1"), block("b", "SELECT 20", "Renamed")]);
    const current = mine([
      block("a", "SELECT 1"),
      { ...block("b", "SELECT 2"), data: { ...block("b", "SELECT 2").data, tags: ["x"] } } as NotebookNode,
    ]);
    const merged = mergeExternalBlocks(base, theirs, current, toNode);
    expect(merged?.[0].nodes[1].data).toMatchObject({ sql: "SELECT 20", title: "Renamed", tags: ["x"] });
  });

  it("takes the outcome of Claude's run, even on a block I edited", () => {
    const traced = (sql: string, outcome: string) => {
      const node = block("a", sql);
      return { ...node, data: { ...node.data, claudeRun: { outcome } } } as unknown as NotebookNode;
    };
    const merged = mergeExternalBlocks(
      file([traced("UPDATE t", "running")]),
      file([traced("UPDATE t", "applied")]),
      mine([traced("UPDATE t -- mine", "running")]),
      toNode,
    );
    expect(merged?.[0].nodes[0].data).toMatchObject({ sql: "UPDATE t -- mine", claudeRun: { outcome: "applied" } });
  });

  it("gives up on a conflict, a deletion or a change it does not merge", () => {
    const theirEdit = file([block("a", "SELECT 10"), block("b", "SELECT 2")]);
    expect(
      mergeExternalBlocks(base, theirEdit, mine([block("a", "SELECT 11"), block("b", "SELECT 2")]), toNode),
    ).toBeNull();
    expect(mergeExternalBlocks(base, theirEdit, mine([block("b", "SELECT 2")]), toNode)).toBeNull();
    expect(
      mergeExternalBlocks(base, file([block("a", "SELECT 1")]), mine([block("a", "SELECT 1")]), toNode),
    ).toBeNull();
    const renamed = file([block("a", "SELECT 1"), block("b", "SELECT 2")], { name: "other" });
    expect(
      mergeExternalBlocks(base, renamed, mine([block("a", "SELECT 1"), block("b", "SELECT 2")]), toNode),
    ).toBeNull();
  });

  it("accepts the same edit made on both sides", () => {
    const theirs = file([block("a", "SELECT 10"), block("b", "SELECT 2")]);
    expect(
      sqlOf(mergeExternalBlocks(base, theirs, mine([block("a", "SELECT 10"), block("b", "SELECT 2")]), toNode)),
    ).toEqual(["SELECT 10", "SELECT 2"]);
  });
});

describe("isDeepEqual", () => {
  it("ignores key order and undefined keys", () => {
    expect(isDeepEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(isDeepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(isDeepEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(isDeepEqual([1, 2], { 0: 1, 1: 2 })).toBe(false);
  });
});

describe("keepClaudeRuns", () => {
  const traced = (id: string, outcome: string) => {
    const node = block(id, "UPDATE t");
    return { ...node, data: { ...node.data, claudeRun: { outcome } } } as unknown as NotebookNode;
  };
  const base = file([block("a", "SELECT 1"), traced("old", "applied"), traced("run", "running")]);

  it("takes new and completed records only", () => {
    const theirs = file([block("a", "SELECT 'theirs'"), traced("old", "applied"), traced("run", "applied"), traced("new", "failed")]);
    const kept = keepClaudeRuns(base, theirs, mine([block("a", "SELECT 'mine'"), traced("run", "running")]), toNode);
    // "old" was deleted here on purpose, long after it was seen.
    expect(kept[0].nodes.map(({ id }) => id)).toEqual(["a", "run", "new"]);
    expect(kept[0].nodes[0].data).toMatchObject({ sql: "SELECT 'mine'" });
    expect(kept[0].nodes[1].data).toMatchObject({ claudeRun: { outcome: "applied" } });
  });

  it("puts the record of a page that is gone on the first one", () => {
    const theirs = file([], { pages: [{ id: "page-9", name: "Gone", nodes: [traced("new", "applied")], edges: [] }] });
    const kept = keepClaudeRuns(base, theirs, mine([]), toNode);
    expect(kept[0].nodes.map(({ id }) => id)).toEqual(["new"]);
  });
});
