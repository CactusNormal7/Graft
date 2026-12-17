import { describe, expect, it } from "vitest";
import { viewCellValue } from "./cellValueView";

describe("viewCellValue", () => {
  it("pretty-prints a JSON object or array", () => {
    expect(viewCellValue('{"a":1,"b":[true]}')).toEqual({
      text: '{\n  "a": 1,\n  "b": [\n    true\n  ]\n}',
      isJson: true,
      length: 18,
    });
  });

  it("leaves other text, numbers and broken JSON as they are", () => {
    expect(viewCellValue("[not json")).toMatchObject({ text: "[not json", isJson: false });
    expect(viewCellValue(42)).toMatchObject({ text: "42", isJson: false });
    expect(viewCellValue('"quoted"')).toMatchObject({ text: '"quoted"', isJson: false });
  });

  it("says NULL for a null value", () => {
    expect(viewCellValue(null)).toEqual({ text: "NULL", isJson: false, length: 0 });
  });
});
