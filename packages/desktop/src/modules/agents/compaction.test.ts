import { describe, expect, it } from "vitest";
import { runsCompact } from "./compaction";

describe("runsCompact", () => {
  it("is the prompt's first command only: that is the one the harness runs", () => {
    expect(runsCompact("compact", [{ name: "compact" }])).toBe(true);
    expect(runsCompact("compact", [{ name: "compact" }, { name: "review" }])).toBe(true);
    // A later command is only asked for in words; nothing compacts.
    expect(runsCompact("compact", [{ name: "review" }, { name: "compact" }])).toBe(false);
    expect(runsCompact(undefined, [{ name: "compact" }])).toBe(false);
    expect(runsCompact("compact", [])).toBe(false);
  });
});
