import { describe, expect, it } from "vitest";
import { commandsToRun } from "./compaction";

describe("commandsToRun", () => {
  it("runs a compaction first, as the harness's own command", () => {
    expect(commandsToRun("compact", { compact: true })).toEqual([{ name: "compact" }]);
    // The first command is the one a harness runs; the rest go in words.
    expect(commandsToRun("compact", { compact: true, commands: [{ name: "review" }] })).toEqual([
      { name: "compact" },
      { name: "review" },
    ]);
  });

  it("leaves a prompt's own commands alone, and drops a compaction the harness can't run", () => {
    expect(commandsToRun("compact", { commands: [{ name: "review" }] })).toEqual([
      { name: "review" },
    ]);
    expect(commandsToRun(undefined, { compact: true })).toEqual([]);
  });
});
