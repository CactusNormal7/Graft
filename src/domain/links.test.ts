import { describe, expect, it } from "vitest";
import {
  checkFlowLink,
  findDownstreamBlocks,
  findUpstreamBlocks,
  orderForExecution,
  rewireFlowLinksForMerge,
  type LinkEnds,
} from "./links";

const flow = (source: string, target: string): LinkEnds => ({ source, target, kind: "flow" });
const blocks = new Set(["a", "b", "c", "d"]);

describe("checkFlowLink", () => {
  it("accepts a link between two SQL blocks", () => {
    expect(checkFlowLink("a", "b", [], blocks)).toEqual({ isAllowed: true });
  });

  it("refuses self links, duplicates and non-SQL ends", () => {
    expect(checkFlowLink("a", "a", [], blocks).isAllowed).toBe(false);
    expect(checkFlowLink("a", "b", [flow("a", "b")], blocks).isAllowed).toBe(false);
    expect(checkFlowLink("a", "result-1", [], blocks).isAllowed).toBe(false);
  });

  it("refuses a link that would close a loop", () => {
    const links = [flow("a", "b"), flow("b", "c")];
    const check = checkFlowLink("c", "a", links, blocks);
    expect(check.isAllowed).toBe(false);
  });

  it("ignores result and dependency links when looking for loops", () => {
    const links: LinkEnds[] = [{ source: "b", target: "a", kind: "dependency" }];
    expect(checkFlowLink("a", "b", links, blocks).isAllowed).toBe(true);
  });
});

describe("reachability", () => {
  const links = [flow("a", "b"), flow("b", "c"), flow("d", "c")];

  it("finds the blocks that run after a block", () => {
    expect([...findDownstreamBlocks("b", links)].sort()).toEqual(["b", "c"]);
  });

  it("finds the blocks that must run before a block", () => {
    expect([...findUpstreamBlocks("c", links)].sort()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("orderForExecution", () => {
  it("keeps reading order when there are no links", () => {
    expect(orderForExecution(["a", "b", "c"], [])).toEqual(["a", "b", "c"]);
  });

  it("runs a link's source before its target, whatever the reading order", () => {
    expect(orderForExecution(["a", "b", "c"], [flow("c", "a")])).toEqual(["b", "c", "a"]);
  });

  it("ignores links that leave the selection", () => {
    expect(orderForExecution(["b", "c"], [flow("a", "b"), flow("c", "b")])).toEqual(["c", "b"]);
  });

  it("still runs blocks caught in a loop from a hand-edited file", () => {
    expect(orderForExecution(["a", "b"], [flow("a", "b"), flow("b", "a")]).sort()).toEqual(["a", "b"]);
  });
});

describe("rewireFlowLinksForMerge", () => {
  it("drops links inside the merge and moves outside ones to the kept block", () => {
    const links = [
      { source: "before", target: "b", label: "setup" },
      { source: "a", target: "b" },
      { source: "b", target: "after" },
      { source: "a", target: "after" },
    ];
    expect(rewireFlowLinksForMerge(links, "a", new Set(["b"]))).toEqual([
      { source: "a", target: "after" },
      { source: "before", target: "a", label: "setup" },
    ]);
  });

  it("drops a rewired link that would close a loop", () => {
    const links = [
      { source: "a", target: "middle" },
      { source: "middle", target: "c" },
    ];
    expect(rewireFlowLinksForMerge(links, "a", new Set(["c"]))).toEqual([{ source: "a", target: "middle" }]);
  });
});
