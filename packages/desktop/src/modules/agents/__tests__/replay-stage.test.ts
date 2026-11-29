import { describe, it, expect } from "vitest";
import type { AgentEntry, AgentTurn } from "@notefig/shared/agent";
import { ReplayStage } from "../agent-collections";
import { testAgentStore } from "@/testing/test-agents";

const turn = (turnId: string): AgentTurn => ({
  turnId,
  taskId: "task_a",
  sessionId: "sess_1",
  status: "completed",
  startedAt: 1,
});

const entry = (id: string, turnId: string, text: string): AgentEntry => ({
  id,
  taskId: "task_a",
  turnId,
  type: "assistant",
  text,
});

describe("ReplayStage.commit", () => {
  it("swaps a long history in with one write per collection, not one per row", () => {
    const store = testAgentStore();
    store.turns.insert([turn("trn_old"), turn("trn_queued")]);
    store.entries.insert([
      entry("evt_0001", "trn_old", "stale"),
      entry("evt_0002", "trn_queued", "queued prompt"),
    ]);

    const stage = new ReplayStage(store);
    for (let i = 0; i < 2000; i++) {
      stage.insert(entry(`evt_r${String(i).padStart(5, "0")}`, "trn_replay", `replayed ${i}`));
    }
    let batches = 0;
    const subscription = store.entries.subscribeChanges(() => batches++);
    stage.commit(turn("trn_replay"), new Set(["trn_queued"]));
    subscription.unsubscribe();

    // Row by row, each write re-derived the collection over every pending
    // one: a long history froze the window for seconds.
    expect(batches).toBeLessThanOrEqual(2);
    const texts = store.entriesForTask("task_a").map((e) => e.text);
    expect(texts).toHaveLength(2001);
    expect(texts).not.toContain("stale");
    expect(texts).toContain("queued prompt");
    expect(store.turnsForTask("task_a").map((t) => t.turnId).sort()).toEqual([
      "trn_queued",
      "trn_replay",
    ]);
  });
});
