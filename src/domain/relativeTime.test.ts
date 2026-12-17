import { describe, expect, it } from "vitest";
import { relativeTime } from "./relativeTime";

const NOW = new Date("2026-12-17T12:00:00Z").getTime();

describe("relativeTime", () => {
  it("rounds to the largest sensible unit", () => {
    expect(relativeTime("2026-12-17T11:59:50Z", NOW)).toBe("just now");
    expect(relativeTime("2026-12-17T11:55:00Z", NOW)).toBe("5 min ago");
    expect(relativeTime("2026-12-17T09:00:00Z", NOW)).toBe("3 h ago");
    expect(relativeTime("2026-12-16T12:00:00Z", NOW)).toBe("yesterday");
    expect(relativeTime("2026-12-13T12:00:00Z", NOW)).toBe("4 days ago");
  });
});
