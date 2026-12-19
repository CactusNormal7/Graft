import { describe, expect, it } from "vitest";
import type { EnumInfo, TableInfo } from "../types";
import { enumLabelCompletion } from "./enumCompletion";

const orders: TableInfo = {
  name: "orders",
  kind: "table",
  columns: [
    { name: "id", data_type: "integer", notnull: true, pk: true },
    { name: "status", data_type: "order_status", notnull: true, pk: false },
    { name: "note", data_type: "text", notnull: false, pk: false },
  ],
  foreign_keys: [],
};
const orderStatus: EnumInfo = { name: "order_status", schema: "public", values: ["open", "paid", "void"] };

describe("enumLabelCompletion", () => {
  it("offers the labels after a comparison with an enum column", () => {
    const text = "SELECT * FROM orders WHERE status = 'pa";
    expect(enumLabelCompletion(text, [orders], [orderStatus])).toEqual({
      from: text.length - 2,
      labels: ["open", "paid", "void"],
    });
  });

  it("works inside an IN list, after labels already written", () => {
    const text = "WHERE o.status IN ('open', ";
    expect(enumLabelCompletion(`${text}'`, [orders], [orderStatus])?.labels).toHaveLength(3);
  });

  it("matches a schema-qualified enum type", () => {
    const qualified = { ...orders, columns: [{ ...orders.columns[1], data_type: '"billing".order_status' }] };
    const billingStatus = { ...orderStatus, name: "billing.order_status", schema: "billing" };
    expect(enumLabelCompletion("status <> '", [qualified], [billingStatus])?.labels).toEqual(["open", "paid", "void"]);
  });

  it("offers nothing for other columns, outside strings, or after a closed string", () => {
    expect(enumLabelCompletion("WHERE note = '", [orders], [orderStatus])).toBeNull();
    expect(enumLabelCompletion("WHERE status = ", [orders], [orderStatus])).toBeNull();
    expect(enumLabelCompletion("WHERE status = 'open' AND x", [orders], [orderStatus])).toBeNull();
  });
});
