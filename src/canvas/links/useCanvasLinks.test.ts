import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { col, table } from "../../test/schema";
import type { LinkEdge } from "../../store/canvasModel";

const orders = table(
  "orders",
  [col("id"), col("customer_id")],
  [{ column: "customer_id", to_table: "customers", to_column: "id" }],
);
const tableNode = (id: string, name: string) => ({ id, type: "table", position: { x: 0, y: 0 }, data: { table: name } });
const state = {
  nodes: [tableNode("n1", "customers"), tableNode("n2", "orders")],
  dbSchema: [table("customers", [col("id")]), orders],
  activeDatabaseId: null as string | null,
};
vi.mock("../../store/useGraftStore", () => ({
  useGraftStore: <Selected>(select: (current: typeof state) => Selected) => select(state),
}));

const { useForeignKeyLinks } = await import("./useCanvasLinks");

function readForeignKeyLinks(): LinkEdge[] {
  let links: LinkEdge[] = [];
  function Probe() {
    links = useForeignKeyLinks();
    return null;
  }
  renderToString(createElement(Probe));
  return links;
}

describe("useForeignKeyLinks", () => {
  it.each([null, "billing"])("links the drawn tables, whichever database is explored (%s)", (activeDatabaseId) => {
    state.activeDatabaseId = activeDatabaseId;
    expect(readForeignKeyLinks()).toMatchObject([
      { source: "n2", target: "n1", data: { kind: "reference", label: "customer_id → id" } },
    ]);
  });
});
