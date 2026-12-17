import { describe, expect, it } from "vitest";
import { MAX_TAG_LENGTH, collectTags, normalizeTag, parseTags, tagsSearchText, withTags } from "./blockTags";

describe("block tags", () => {
  it("normalizes a tag to lowercase, without #, with dashes for spaces", () => {
    expect(normalizeTag("  #To Review ")).toBe("to-review");
    expect(normalizeTag("x".repeat(MAX_TAG_LENGTH + 5))).toHaveLength(MAX_TAG_LENGTH);
  });

  it("reads several tags from one input and drops empty or repeated ones", () => {
    expect(parseTags("#perf, v2.3  perf,,")).toEqual(["perf", "v2.3"]);
  });

  it("adds tags after the existing ones without duplicates", () => {
    expect(withTags(["perf"], ["audit", "perf"])).toEqual(["perf", "audit"]);
  });

  it("lists every tag of a page once, sorted", () => {
    expect(collectTags([{ tags: ["perf", "audit"] }, {}, { tags: ["audit", "billing"] }])).toEqual([
      "audit",
      "billing",
      "perf",
    ]);
  });

  it("writes tags as the palette searches them", () => {
    expect(tagsSearchText(["perf", "v2.3"])).toBe("#perf #v2.3");
    expect(tagsSearchText(undefined)).toBe("");
  });
});
