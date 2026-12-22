import { describe, expect, it } from "vitest";
import { splitScript } from "./scriptSplit";

describe("splitScript", () => {
  it("keeps each statement as written, with the comments that introduce it", () => {
    const script =
      "-- Create\nCREATE TABLE t (a TEXT DEFAULT ';');\n\n/* seed */ INSERT INTO t VALUES ('x;y');\n-- done";
    expect(splitScript(script)).toEqual({
      isSplittable: true,
      statements: [
        "-- Create\nCREATE TABLE t (a TEXT DEFAULT ';');",
        "/* seed */ INSERT INTO t VALUES ('x;y');\n-- done",
      ],
    });
  });

  it("keeps a dollar-quoted function body whole", () => {
    const script = "CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql;\nSELECT f();";
    const split = splitScript(script);
    expect(split.isSplittable && split.statements).toEqual([
      "CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql;",
      "SELECT f();",
    ]);
  });

  it("refuses a BEGIN … END body it would cut, and a single statement", () => {
    const trigger = "CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET n = n + 1; END;\nSELECT 1;";
    expect(splitScript(trigger).isSplittable).toBe(false);
    expect(splitScript("SELECT 1; -- only one")).toEqual({
      isSplittable: false,
      reason: "It holds a single statement.",
    });
  });
});
