import { describe, it, expect, vi, beforeEach } from "vitest";

import {
  createSeen,
  lastSeenAt,
  seenKey,
  seenSince,
  targetOfTab,
  type SeenApi,
} from "@/modules/seen";
import { createPromptRounds, type PromptRoundsApi } from "@/modules/prompt-rounds";
import { agentTabId, RELEASE_NOTES_TAB_ID } from "@/modules/tabs";
import { createNodeTestDb } from "@/testing/node-db";
import { createHooks, type Hooks } from "@notefig/core";

const settled = (taskId: string, turnId: string, at = 1) =>
  ({ taskId, turnId, status: "completed", at }) as const;

describe("seen", () => {
  let rounds: PromptRoundsApi;
  let seen: SeenApi;
  let hooks: Hooks;
  let db: ReturnType<typeof createNodeTestDb>;

  beforeEach(() => {
    db = createNodeTestDb();
    hooks = createHooks();
    rounds = createPromptRounds({
      persistence: db.get(),
      turns: { get: () => undefined },
      transcript: () => [],
      hooks,
    });
    seen = createSeen({ persistence: db.get(), rounds: rounds.collection, hooks });
  });

  it("what was seen of a document is the new path's once it moves", async () => {
    await seen.markSeen({ kind: "document", id: "/ws/untitled.md" }, 50);
    await seen.markSeen({ kind: "document", id: "/ws/plan.md" }, 20);
    await seen.markSeen({ kind: "document", id: "/ws/kept.md" }, 30);
    await seen.recordMoved({
      workspacePath: "/ws",
      moves: [{ from: "/ws/untitled.md", to: "/ws/plan.md" }],
    });
    expect(seen.collection.get("document:/ws/untitled.md")).toBeUndefined();
    expect(seen.collection.get("document:/ws/plan.md")?.lastSeenAt).toBe(50);
    expect(seen.collection.get("document:/ws/kept.md")?.lastSeenAt).toBe(30);
  });

  it("maps tabs to targets: task for chat tabs, document for files, nothing else", () => {
    expect(targetOfTab(agentTabId("task_1"))).toEqual({ kind: "task", id: "task_1" });
    expect(targetOfTab("/ws/doc.md")).toEqual({ kind: "document", id: "/ws/doc.md" });
    expect(targetOfTab(RELEASE_NOTES_TAB_ID)).toBeNull();
    expect(targetOfTab(null)).toBeNull();
  });

  it("a widget round lands on its document, a session's own turn on its task", async () => {
    expect(seen.targetOfSettledTurn(settled("task_1", "t1"))).toEqual({ kind: "task", id: "task_1" });
    await rounds.recordStarted({
      taskId: "task_1",
      turnId: "t1",
      workspacePath: "/ws",
      documentPath: "/ws/doc.md",
      prompt: "p",
      blobId: "blob_1",
      typedPrompt: "p",
    });
    expect(seen.targetOfSettledTurn(settled("task_1", "t1"))).toEqual({
      kind: "document",
      id: "/ws/doc.md",
    });
  });

  it("the ledger starts at its first launch: a target it has no look for was seen then", async () => {
    const times = () => new Map([...seen.collection.values()].map((r) => [r.id, r.lastSeenAt]));
    vi.useFakeTimers({ now: 1_000 });
    try {
      await seen.ready();
      await seen.markSeen({ kind: "task", id: "task_1" }, 2_000);
      expect(lastSeenAt(times(), { kind: "task", id: "task_1" })).toBe(2_000);
      expect(lastSeenAt(times(), { kind: "task", id: "task_never" })).toBe(1_000);
      // A look from before the start is no later than the start.
      expect(lastSeenAt(new Map([["since", 1_000], ["task:old", 500]]), { kind: "task", id: "old" })).toBe(1_000);

      // A later launch keeps where it started.
      vi.setSystemTime(5_000);
      const relaunched = createSeen({ persistence: db.get(), rounds: rounds.collection, hooks });
      await relaunched.ready();
      const kept = new Map([...relaunched.collection.values()].map((r) => [r.id, r.lastSeenAt]));
      expect(seenSince(kept)).toBe(1_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a tab in front is seen now, and a seen time never moves backwards", async () => {
    await seen.markSeen({ kind: "task", id: "task_1" }, 10);
    await seen.markSeen({ kind: "task", id: "task_1" }, 5);
    const times = new Map([...seen.collection.values()].map((r) => [r.id, r.lastSeenAt]));
    expect(lastSeenAt(times, { kind: "task", id: "task_1" })).toBe(10);
    expect(lastSeenAt(times, { kind: "task", id: "task_other" })).toBe(0);
  });

  it("a turn settling on the target in front is seen as it lands; elsewhere it is not", async () => {
    seen.setActiveTab(agentTabId("task_1"));
    await vi.waitFor(() =>
      expect(seen.collection.get(seenKey({ kind: "task", id: "task_1" }))).toBeDefined(),
    );
    const activated = seen.collection.get("task:task_1")!.lastSeenAt;
    // In the same tick, not after an await: what reads the settle as news
    // (modules/notifications) revalidates in a microtask, and must find it
    // seen already.
    void seen.recordSettledTurn(settled("task_1", "t1", activated + 5));
    expect(seen.collection.get("task:task_1")?.lastSeenAt).toBe(activated + 5);

    await seen.recordSettledTurn(settled("task_2", "t2", activated + 6));
    expect(seen.collection.get("task:task_2")).toBeUndefined();
  });

  it("the boot listener hears settled turns from the app event", async () => {
    const stop = seen.track();
    seen.setActiveTab("/ws/doc.md");
    await rounds.recordStarted({
      taskId: "task_9",
      turnId: "t9",
      workspacePath: "/ws",
      documentPath: "/ws/doc.md",
      prompt: "p",
      blobId: "blob_1",
      typedPrompt: "p",
    });
    const at = Date.now() + 1_000;
    hooks.emit("agent:turn-settled", settled("task_9", "t9", at));
    // Seen at the turn's own settle time — the value its round stores.
    await vi.waitFor(() =>
      expect(seen.collection.get("document:/ws/doc.md")?.lastSeenAt).toBe(at),
    );
    stop();
  });

  it("a turn settling while the window is in the background needs attention", async () => {
    const stop = seen.track();
    try {
      seen.setActiveTab(agentTabId("task_1"));
      await vi.waitFor(() =>
        expect(seen.collection.get("task:task_1")).toBeDefined(),
      );
      const activated = seen.collection.get("task:task_1")!.lastSeenAt;
      // The blur lands synchronously: a turn settling right after it is not
      // read against the tab that was in front.
      window.dispatchEvent(new Event("blur"));
      await seen.recordSettledTurn(settled("task_1", "t1", activated + 5));
      expect(seen.collection.get("task:task_1")?.lastSeenAt).toBe(activated);

      // Coming back marks it seen.
      window.dispatchEvent(new Event("focus"));
      await vi.waitFor(() =>
        expect(seen.collection.get("task:task_1")!.lastSeenAt).toBeGreaterThan(
          activated,
        ),
      );
    } finally {
      stop();
    }
  });
});
