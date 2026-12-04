import { describe, it, expect, vi, beforeEach } from "vitest";
import { createLoopbackPair, type AgentTransport } from "@notefig/agent";
import type { AgentTaskStatus } from "@notefig/shared/agent";
import { FakeAgent } from "../mock-harness";
import {
  AGENT_TASKS_COLLECTION_ID,
  bootAgentTaskRow,
  parsePersistedAgentTask,
} from "../agent-persistence";
import type { AgentRuntime, AgentRuntimeDeps } from "../agent-service";
import {
  createAgentStore,
  type AgentStore,
  type AgentTaskRow,
} from "../agent-collections";
import { createNodeTestDb, type NodeTestDb } from "@/testing/node-db";
import { fakeMcpEndpoint, testAgents } from "@/testing/test-agents";
import { testKv } from "@/testing/test-kv";
import { deriveAttention } from "@/utils/attention";
import { workspaceKey } from "@/utils/path";

// The tasks collection persists into a real (in-memory) SQLite through the
// same driver the desktop uses, so these tests exercise write-through and the
// boot mapping end to end rather than against a stub. Each test gets its own
// database, store and runtime.
let db: NodeTestDb;
let store: AgentStore;
let runtime: AgentRuntime;
let harnesses: AgentRuntimeDeps["harnesses"];
/** What the next spawned harness process talks over. */
let transportFactory: (() => AgentTransport) | null;
/** The status of each task that has a live runtime, as boot sees it. */
let live: Map<string, AgentTaskStatus>;

function taskRow(overrides: Partial<AgentTaskRow> = {}): AgentTaskRow {
  return {
    taskId: "task_a",
    workspacePath: "/ws",
    title: "Rewrite chapter 3",
    status: "idle",
    harnessId: "claude-code",
    sessionId: "sess_1",
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

/** A row as a previous session would have left it behind in storage. */
async function seedDisk(overrides: Partial<AgentTaskRow> = {}): Promise<void> {
  await store.tasks.insert(taskRow(overrides)).isPersisted.promise;
}

function onDisk(taskId: string): Record<string, unknown> | undefined {
  return db
    .storedRows(AGENT_TASKS_COLLECTION_ID)
    .find((row) => row.key === taskId)?.value;
}

/** What the agents module runs at startup, once the collection has
 *  hydrated — given the tasks this test says are live. */
async function boot(): Promise<void> {
  await store.reconcile((taskId) => live.get(taskId));
}

/** Attention over the current store state, with no other rounds/asks. */
function attentionForTasks(
  tasks: AgentTaskRow[],
  seen: ReadonlyMap<string, number> = new Map(),
) {
  return deriveAttention({
    tasks,
    rounds: [],
    runningTurns: [],
    openWorkspaceKeys: new Set([workspaceKey("/ws")]),
    pendingPermissions: [],
    seen,
  });
}

beforeEach(async () => {
  db = createNodeTestDb();
  store = createAgentStore(db.get());
  transportFactory = null;
  live = new Map();
  let deps;
  ({ runtime, deps } = testAgents({
    store,
    proc: {
      createMcpEndpoint: () => fakeMcpEndpoint(),
      createAgentTransport: () => transportFactory!(),
    },
  }));
  harnesses = deps.harnesses;
  await store.tasks.preload(); // start the collection (idempotent)
  // As at runtime once startup has loaded them; the revival that comes
  // before has a test of its own.
  await harnesses.ready();
});

describe("pure helpers", () => {
  it("parsePersistedAgentTask keeps a valid row, drops garbage", () => {
    expect(parsePersistedAgentTask(taskRow())?.taskId).toBe("task_a");
    for (const junk of ["hello", null, { taskId: "task_x" }]) {
      expect(parsePersistedAgentTask(junk)).toBeNull();
    }
  });

  it("accepts status-less rows written by the pre-full-row design", () => {
    const { status: _dropped, ...legacy } = taskRow();
    const parsed = parsePersistedAgentTask(legacy);
    expect(parsed).not.toBeNull();
    expect(bootAgentTaskRow(parsed!)).toMatchObject({
      taskId: "task_a",
      status: "restored",
    });
  });

  it("bootAgentTaskRow maps to restored and drops runtime-only fields", () => {
    const boot = bootAgentTaskRow({
      ...taskRow({ status: "running" }),
      authRequired: true,
      authHint: "hint",
      // Session settings are re-advertised by session/load (MET-81).
      configOptions: [
        {
          id: "mode",
          name: "Mode",
          type: "select",
          currentValue: "plan",
          options: [{ value: "plan", name: "Plan" }],
        },
      ],
    });
    expect(boot).toEqual(taskRow({ status: "restored" }));
    expect(bootAgentTaskRow(taskRow({ sessionId: undefined }))).toBeNull();
  });

  it("lastSettled is not runtime-only: it validates and survives the boot mapping", () => {
    const lastSettled = { turnId: "trn_1", at: 7, status: "completed" as const };
    const stored = parsePersistedAgentTask({ ...taskRow({ status: "idle" }), lastSettled });
    expect(stored?.lastSettled).toEqual(lastSettled);
    expect(bootAgentTaskRow(stored!)).toMatchObject({ status: "restored", lastSettled });
    expect(
      parsePersistedAgentTask({ ...taskRow({}), lastSettled: { turnId: "x", at: 1, status: "cancelled" } }),
    ).toBeNull();
  });

  it("the agent's name is durable: it survives the boot mapping, and an unknown source reads as unnamed", () => {
    const named = parsePersistedAgentTask(taskRow({ titleSource: "agent" }));
    expect(bootAgentTaskRow(named!)).toMatchObject({ title: "Rewrite chapter 3", titleSource: "agent" });

    const legacy = bootAgentTaskRow(parsePersistedAgentTask(taskRow())!);
    expect(legacy).not.toHaveProperty("titleSource");

    const garbled = parsePersistedAgentTask({ ...taskRow(), titleSource: "user" });
    expect(garbled?.taskId).toBe("task_a");
    expect(garbled?.titleSource).toBeUndefined();
  });

  it("auto-approve is durable, and anything but true reads as asking", () => {
    const told = parsePersistedAgentTask({ ...taskRow(), autoApprove: true });
    expect(bootAgentTaskRow(told!)).toMatchObject({ autoApprove: true });
    expect(bootAgentTaskRow(parsePersistedAgentTask(taskRow())!)).not.toHaveProperty("autoApprove");
    const garbled = parsePersistedAgentTask({ ...taskRow(), autoApprove: "yes" });
    expect(garbled?.taskId).toBe("task_a");
    expect(garbled?.autoApprove).toBeUndefined();
  });

  it("the mark's slots are durable, and one out of range reads as none", () => {
    const slotted = parsePersistedAgentTask(taskRow({ colorSlot: 11, shapeSlot: 23 }));
    expect(bootAgentTaskRow(slotted!)).toMatchObject({ colorSlot: 11, shapeSlot: 23 });
    const bare = bootAgentTaskRow(parsePersistedAgentTask(taskRow())!);
    expect(bare).not.toHaveProperty("colorSlot");
    expect(bare).not.toHaveProperty("shapeSlot");
    for (const [colorSlot, shapeSlot] of [[12, 24], [-1, -1], [1.5, 2.5], ["a", "b"]]) {
      const garbled = parsePersistedAgentTask({ ...taskRow(), colorSlot, shapeSlot });
      expect(garbled?.taskId).toBe("task_a");
      expect(garbled?.colorSlot).toBeUndefined();
      expect(garbled?.shapeSlot).toBeUndefined();
    }
  });

  it("the prompt count is durable, and a garbled one reads as none", () => {
    const counted = parsePersistedAgentTask(taskRow({ promptCount: 7 }));
    expect(bootAgentTaskRow(counted!)).toMatchObject({ promptCount: 7 });
    const garbled = parsePersistedAgentTask({ ...taskRow(), promptCount: -1 });
    expect(garbled?.taskId).toBe("task_a");
    expect(garbled?.promptCount).toBeUndefined();
  });

  it("session usage is durable: it survives the boot mapping, and a malformed one drops alone", () => {
    const tokens = { input: 1, cacheRead: 2, cacheWrite: 0, output: 3, thought: 0 };
    const total = { tokens, cost: { amount: 0.5, currency: "USD" } };
    const usage = {
      total,
      byModel: [{ model: "m", usage: total }],
      turns: 1,
      context: { used: 10, size: 100 },
    };
    const stored = parsePersistedAgentTask({ ...taskRow({}), usage });
    expect(bootAgentTaskRow(stored!)).toMatchObject({ status: "restored", usage });

    const garbled = parsePersistedAgentTask({ ...taskRow({}), usage: { turns: "many" } });
    expect(garbled?.taskId).toBe("task_a");
    expect(garbled?.usage).toBeUndefined();
  });

  it("a saved cost keeps its type; one saved before types existed is money", () => {
    const tokens = { input: 1, cacheRead: 0, cacheWrite: 0, output: 1, thought: 0 };
    const row = (cost: object) => {
      const total = { tokens, cost };
      return parsePersistedAgentTask({
        ...taskRow({}),
        usage: { total, byModel: [{ model: "m", usage: total }], turns: 1, context: null },
      })?.usage;
    };
    expect(row({ amount: 0.5, currency: "USD" })?.total.cost?.type).toBe("currency");
    const credits = { amount: 2.5, currency: "devin-credit", type: "credits" };
    expect(row(credits)?.total.cost).toEqual(credits);
    expect(row(credits)?.byModel[0].usage.cost).toEqual(credits);
  });

});

describe("persisted tasks collection", () => {
  it("boot demotes dead sessionful rows to restored and drops sessionless ones", async () => {
    await seedDisk({ status: "running" });
    await seedDisk({
      taskId: "task_never",
      sessionId: undefined,
      status: "error",
    });

    await boot();

    expect(store.tasks.get("task_a")).toMatchObject({
      status: "restored",
      title: "Rewrite chapter 3",
    });
    // Nothing to revive without a session — and it leaves storage too, rather
    // than lingering as a row no boot will ever surface.
    expect(store.tasks.get("task_never")).toBeUndefined();
    expect(onDisk("task_never")).toBeUndefined();
  });

  it("boot drops runtime-only fields along with the demotion", async () => {
    await seedDisk({ status: "running", authHint: "run `claude login`" });

    await boot();

    expect(store.tasks.get("task_a")).toMatchObject({
      status: "restored",
    });
    // In memory the key lingers holding `undefined` — the strip is an
    // assignment, because a draft ignores `delete` and a delete-then-insert
    // pair could not be made atomic. Every consumer reads that as absent...
    expect(store.tasks.get("task_a")!.authHint).toBeUndefined();
    // ...and it really is absent in storage, so the next launch loads the
    // clean boot shape.
    expect(onDisk("task_a")).not.toHaveProperty("authHint");
  });

  it("boot never clobbers a task with a live runtime", async () => {
    await seedDisk({ status: "running" });
    live.set("task_a", "running");

    await boot();

    expect(store.tasks.get("task_a")).toMatchObject({
      status: "running",
    });
  });

  it("a foreign status on a live task's stored row falls back to the runtime status", async () => {
    // The schema only validates status as a string, so a row written by a
    // future/older build must not smuggle a value into the union.
    await seedDisk({ status: "bogus" as AgentTaskRow["status"] });
    live.set("task_a", "running");

    await boot();

    expect(store.tasks.get("task_a")).toMatchObject({
      status: "running",
    });
  });

  it("boot deletes a stored row that no longer validates", async () => {
    await seedDisk();
    // Corrupt it the way an older build or a schema change would.
    await store.tasks.update("task_a", (draft) => {
      (draft as unknown as { workspacePath: unknown }).workspacePath = 42;
    }).isPersisted.promise;

    await boot();

    expect(store.tasks.get("task_a")).toBeUndefined();
    expect(onDisk("task_a")).toBeUndefined();
  });

  it("boot is idempotent — a second run changes nothing", async () => {
    await seedDisk({ status: "running" });
    await boot();
    const afterFirst = onDisk("task_a");

    await boot();

    expect(onDisk("task_a")).toEqual(afterFirst);
    expect(store.tasks.get("task_a")).toMatchObject({
      status: "restored",
    });
  });

  it("rolls a mutation back when the write cannot be committed", async () => {
    // The tradeoff MET-124 accepted: the persistence wrapper commits after our
    // handlers and its throw is not interceptable, so persistence is no longer
    // best-effort. Asserted rather than assumed, because it is a behavior
    // change from the KV era.
    db.breakWrites("disk full");

    await expect(
      store.tasks.insert(taskRow()).isPersisted.promise,
    ).rejects.toThrow(/disk full/);

    // The rollback lands after the rejection settles.
    await vi.waitFor(() => {
      expect(store.tasks.get("task_a")).toBeUndefined();
    });
  });

  it("mutations persist a clean row, and delete removes it", async () => {
    await store.tasks.insert(taskRow()).isPersisted.promise;
    expect(onDisk("task_a")).toMatchObject({
      taskId: "task_a",
      status: "idle",
    });
    // TanStack's enumerable `$`-virtuals (`$origin`, `$synced`, …) must not
    // reach storage. The wrapper gives us no hook to strip them, so if upstream
    // ever starts persisting them this is what catches it.
    expect(
      Object.keys(onDisk("task_a")!).some((key) => key.startsWith("$")),
    ).toBe(false);

    await store.tasks.update("task_a", (draft) => {
      draft.status = "running";
    }).isPersisted.promise;
    expect(onDisk("task_a")).toMatchObject({ status: "running" });

    await store.tasks.delete("task_a").isPersisted.promise;
    expect(onDisk("task_a")).toBeUndefined();
  });
});

describe("lifecycle", () => {
  it("workspace dispose demotes sessionful rows to restored (persisted), drops sessionless", async () => {
    store.tasks.insert(
      taskRow({
        status: "idle",
        lastSettled: { turnId: "trn_1", at: 7, status: "completed" },
      }),
    );
    store.tasks.insert(
      taskRow({ taskId: "task_never", sessionId: undefined, status: "error" }),
    );

    await runtime.disposeWorkspace("/ws");

    expect(store.tasks.get("task_a")).toMatchObject({
      status: "restored",
      lastSettled: { turnId: "trn_1", at: 7, status: "completed" },
    });
    // Demoting changes nothing about what the user has seen: a turn they
    // looked at stays quiet, one they never saw still needs them.
    const looked = new Map([["task:task_a", 7]]);
    expect(attentionForTasks(store.tasks.toArray, looked).items).toEqual([]);
    expect(attentionForTasks(store.tasks.toArray).items).toHaveLength(1);
    expect(store.tasks.get("task_never")).toBeUndefined();
    // dispose does not await durability — it demotes optimistically and lets
    // the commits land behind it.
    await vi.waitFor(() => {
      expect(onDisk("task_a")).toMatchObject({ status: "restored" });
      expect(onDisk("task_never")).toBeUndefined();
    });
  });

  it("booting a stored session into restored keeps only what was never seen", async () => {
    await seedDisk({
      status: "running",
      lastSettled: { turnId: "trn_1", at: 7, status: "completed" },
    });
    // No live runtime: reconcile boots the row back as restored.
    await boot();

    expect(store.tasks.get("task_a")).toMatchObject({ status: "restored" });
    const looked = new Map([["task:task_a", 7]]);
    expect(attentionForTasks(store.tasks.toArray, looked).items).toEqual([]);
    expect(attentionForTasks(store.tasks.toArray).items).toHaveLength(1);
  });

  it("delete removes the row, its transcript rows, and the disk row", async () => {
    store.tasks.insert(taskRow({ status: "unavailable" }));
    store.entries.insert({
      id: "evt_1",
      taskId: "task_a",
      turnId: "trn_1",
      type: "user",
      text: "hello",
      createdAt: 1,
    });
    store.turns.insert({
      turnId: "trn_1",
      taskId: "task_a",
      sessionId: "sess_1",
      status: "completed",
      startedAt: 1,
    });

    await runtime.delete("task_a");

    expect(store.tasks.get("task_a")).toBeUndefined();
    expect(
      store.entries.toArray.filter((e) => e.taskId === "task_a"),
    ).toEqual([]);
    expect(
      store.turns.toArray.filter((t) => t.taskId === "task_a"),
    ).toEqual([]);
    await vi.waitFor(() => expect(onDisk("task_a")).toBeUndefined());
  });
});

describe("revival via session/load", () => {
  function restoredRow(): void {
    // The same shape a boot load produces (write-through persists it too —
    // harmless, matches disk exactly).
    store.tasks.insert(taskRow({ status: "restored" }));
  }

  it("replays history into the transcript and leaves the task promptable", async () => {
    restoredRow();
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    transportFactory = () => client;
    agent.onLoadSession = async (params, a) => {
      a.update(params.sessionId, {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "original prompt" },
      });
      a.update(params.sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tc1",
        title: "Read",
        status: "completed",
        rawInput: { file_path: "readme.md" },
      });
      a.update(params.sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "original reply" },
      });
      return {};
    };

    const revival = runtime.revive("task_a");
    expect(revival).not.toBeNull();
    await revival!.started;

    expect(agent.loadSessionParams).toMatchObject({ sessionId: "sess_1" });
    const entries = store.entries.toArray
      .filter((e) => e.taskId === "task_a")
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(entries.map((e) => e.type)).toEqual([
      "user",
      "tool_call",
      "assistant",
    ]);
    // Replayed entries carry NO createdAt (MET-94): ACP has no timestamps,
    // and a revival-time stamp would lie.
    expect(entries.map((e) => e.createdAt)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(store.tasks.get("task_a")!.status).toBe("idle");

    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    runtime.getOrRevive("task_a")!.prompt("follow-up");
    await vi.waitFor(() => {
      const turns = store.turns.toArray.filter(
        (t) => t.taskId === "task_a" && t.stopReason === "end_turn",
      );
      expect(turns.length).toBe(1);
    });
    // …while live entries after the revival are stamped as usual.
    const liveUser = store.entries.toArray.find(
      (e) => e.taskId === "task_a" && e.text === "follow-up",
    );
    expect(liveUser?.createdAt).toBeTypeOf("number");
    await runtime.disposeWorkspace("/ws");
  });

  it("replayed tool calls stuck pending/in_progress resolve as completed", async () => {
    restoredRow();
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    transportFactory = () => client;
    // Adapters replay tool calls with whatever status they were snapshotted
    // at — a call that was mid-flight replays as in_progress (or with no
    // status at all) and nothing will ever finish it: the replay turn is
    // synthetic and no live turn boundary resolves its lingerers.
    agent.onLoadSession = async (params, a) => {
      a.update(params.sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tc_pending",
        title: "Edit",
        status: "in_progress",
        rawInput: { file_path: "notes.md" },
      });
      a.update(params.sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tc_statusless",
        title: "Read",
        rawInput: { file_path: "readme.md" },
      });
      a.update(params.sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tc_failed",
        title: "Bash",
        status: "failed",
        rawInput: { command: "exit 1" },
      });
      return {};
    };

    await runtime.revive("task_a")!.started;

    const statuses = Object.fromEntries(
      store.entries.toArray
        .filter((e) => e.taskId === "task_a" && e.type === "tool_call")
        .map((e) => [e.toolCallId, e.toolCall?.status]),
    );
    expect(statuses).toEqual({
      tc_pending: "completed",
      tc_statusless: "completed",
      // A terminal status replayed from history is kept, not overwritten.
      tc_failed: "failed",
    });
    await runtime.disposeWorkspace("/ws");
  });

  it("prompting a restored task revives it and queues the prompt", async () => {
    restoredRow();
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    transportFactory = () => client;
    agent.onLoadSession = async () => ({});
    agent.onPrompt = async () => ({ stopReason: "end_turn" });

    runtime.getOrRevive("task_a")!.prompt("wake up");

    await vi.waitFor(() => {
      const turns = store.turns.toArray.filter(
        (t) => t.taskId === "task_a",
      );
      expect(turns.some((t) => t.status === "completed")).toBe(true);
    });
    await runtime.disposeWorkspace("/ws");
  });

  it("a failed session/load lands the row on unavailable and errors queued prompts", async () => {
    restoredRow();
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    transportFactory = () => client;
    agent.onLoadSession = async () => {
      throw new Error("session gone");
    };

    runtime.getOrRevive("task_a")!.prompt("wake up");

    await vi.waitFor(() => {
      expect(store.tasks.get("task_a")!.status).toBe("unavailable");
      const turns = store.turns.toArray.filter(
        (t) => t.taskId === "task_a",
      );
      expect(turns.some((t) => t.status === "error")).toBe(true);
    });
    // The disk row survives (delete is the user's call), and a later boot
    // load would map it straight back to "restored" for a retry.
    expect(onDisk("task_a")).toBeDefined();
    await runtime.disposeWorkspace("/ws");
  });

  it("a failed start tears its transport down instead of leaking the process", async () => {
    restoredRow();
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const close = vi.spyOn(client, "close");
    transportFactory = () => client;
    agent.onLoadSession = async () => {
      throw new Error("session gone");
    };

    await runtime.revive("task_a")!.started.catch(() => {});

    expect(close).toHaveBeenCalled();
    // The close event fired by our own teardown must not stomp the
    // "unavailable" verdict either (handleTransportClose keeps it).
    expect(store.tasks.get("task_a")!.status).toBe("unavailable");
    await runtime.disposeWorkspace("/ws");
  });

  it("a dispose mid-revival never stomps the demoted row (StrictMode boot)", async () => {
    restoredRow();
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let release: (() => void) | undefined;
    agent.onLoadSession = () =>
      new Promise<Record<string, never>>((resolve) => {
        release = () => resolve({});
      });
    transportFactory = () => client;

    const revival = runtime.revive("task_a")!;
    // Workspace teardown lands while session/load is still in flight — the
    // exact StrictMode boot sequence. The late start() failure must not
    // write "error" over the demoted row.
    await runtime.disposeWorkspace("/ws");
    release?.();
    await Promise.race([
      revival.started.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 50)),
    ]);

    expect(store.tasks.get("task_a")).toMatchObject({
      status: "restored",
    });
  });

  it("re-reviving after a workspace close does not duplicate the transcript", async () => {
    restoredRow();
    const replay = async (params: { sessionId: string }, a: FakeAgent) => {
      a.update(params.sessionId, {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "original prompt" },
      });
      a.update(params.sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "original reply" },
      });
      return {};
    };
    const [client1, agentSide1] = createLoopbackPair();
    const agent1 = new FakeAgent(agentSide1);
    agent1.onLoadSession = replay;
    transportFactory = () => client1;
    await runtime.revive("task_a")!.started;

    await runtime.disposeWorkspace("/ws"); // demotes back to "restored"

    const [client2, agentSide2] = createLoopbackPair();
    const agent2 = new FakeAgent(agentSide2);
    agent2.onLoadSession = replay;
    transportFactory = () => client2;
    await runtime.revive("task_a")!.started;

    const entries = store.entries.toArray.filter(
      (e) => e.taskId === "task_a" && e.type !== "unknown",
    );
    expect(entries.map((e) => e.type).sort()).toEqual(["assistant", "user"]);
    await runtime.disposeWorkspace("/ws");
  });

  it("a settings switch on a restored row revives it first, then switches (MET-81)", async () => {
    restoredRow();
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    transportFactory = () => client;
    agent.onLoadSession = async () => ({
      modes: {
        currentModeId: "default",
        availableModes: [
          { id: "default", name: "Default" },
          { id: "plan", name: "Plan" },
        ],
      },
    });

    expect(await runtime.setConfigOption("task_a", "mode", "plan")).toEqual({
      ok: true,
    });
    expect(agent.loadSessionParams).toMatchObject({ sessionId: "sess_1" });
    expect(agent.setParams.get("session/set_mode")).toEqual({
      sessionId: "sess_1",
      modeId: "plan",
    });
    const row = store.tasks.get("task_a")!;
    expect(row.status).toBe("idle");
    expect(row.configOptions?.[0].currentValue).toBe("plan");
  });

  it("revive is a no-op for unknown, unavailable or sessionless tasks", () => {
    expect(runtime.revive("task_missing")).toBeNull();
    store.tasks.insert(taskRow({ status: "unavailable" }));
    expect(runtime.revive("task_a")).toBeNull();
    store.tasks.update("task_a", (draft) => {
      draft.status = "error";
      draft.sessionId = undefined;
    });
    expect(runtime.revive("task_a")).toBeNull();
  });

  it("revives a session whose agent exited (an errored row with a session)", async () => {
    store.tasks.insert(taskRow({ status: "error" }));
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    transportFactory = () => client;
    const revival = runtime.revive("task_a");
    expect(revival).not.toBeNull();
    await revival!.started;
    expect(store.tasks.get("task_a")?.status).toBe("idle");
    expect(agent.loadSessionParams).toMatchObject({ sessionId: "sess_1" });
  });
});

describe("revival before the harness rows have loaded", () => {
  /** A runtime whose custom harness is still in the settings an older
   *  version kept, so its rows are not loaded until something waits. */
  async function startingUp() {
    const kv = testKv();
    await kv.write("harness-settings", "custom", [
      {
        id: "custom:lab",
        label: "Lab",
        command: "lab-acp",
        args: [],
        env: {},
        mcpRegistrationOverride: "none",
        enabled: true,
      },
    ]);
    const spawned: string[] = [];
    const agents = testAgents({
      store,
      kv,
      proc: {
        createMcpEndpoint: () => fakeMcpEndpoint(),
        createAgentTransport: ({ harness }) => {
          spawned.push(harness.command);
          return transportFactory!();
        },
      },
    });
    store.tasks.insert(taskRow({ status: "restored", harnessId: "custom:lab" }));
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    transportFactory = () => client;
    agent.onLoadSession = async () => ({});
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    return { ...agents, spawned, agent };
  }

  it("waits for them, so a custom harness's session revives with its command", async () => {
    const { runtime, spawned, agent } = await startingUp();

    await runtime.revive("task_a")!.started;

    expect(spawned).toEqual(["lab-acp"]);
    expect(agent.loadSessionParams).toMatchObject({ sessionId: "sess_1" });
    expect(store.tasks.get("task_a")!.status).not.toBe("unavailable");
    await runtime.disposeWorkspace("/ws");
  });

  it("records a prompt at once and sends it once the task is live", async () => {
    const { runtime, agents } = await startingUp();

    const sent = agents.task("task_a").prompt("wake up");
    // Recorded as any queued prompt is, so a widget waiting on it finds it.
    expect(store.turns.get(sent.turnId)?.status).toBe("queued");
    expect(
      store.entries.toArray.some(
        (entry) => entry.turnId === sent.turnId && entry.text === "wake up",
      ),
    ).toBe(true);

    expect(await sent.completed).toMatchObject({ status: "completed" });
    expect(
      store.turns.toArray.find((turn) => turn.turnId === sent.turnId)?.status,
    ).toBe("completed");
    await runtime.disposeWorkspace("/ws");
  });

  it("takes a held prompt back", async () => {
    const { runtime, agents, agent } = await startingUp();
    const prompted: unknown[] = [];
    agent.onPrompt = async (params) => {
      prompted.push(params);
      return { stopReason: "end_turn" };
    };

    const sent = agents.task("task_a").prompt("never mind");
    agents.task("task_a").removeQueuedPrompt(sent.turnId);

    expect(await sent.completed).toEqual({ status: "cancelled" });
    expect(store.turns.get(sent.turnId)).toBeUndefined();
    await runtime.revive("task_a")!.started;
    expect(prompted).toEqual([]);
    await runtime.disposeWorkspace("/ws");
  });

  it("is called off, its held prompts cancelled, when every workspace goes (the tunnel drops)", async () => {
    const { runtime, agents, spawned } = await startingUp();

    const sent = agents.task("task_a").prompt("wake up");
    const revival = runtime.revive("task_a")!;
    await runtime.disposeAll();
    await revival.started;

    expect(spawned).toEqual([]);
    expect(await sent.completed).toEqual({ status: "cancelled" });
    expect(store.turns.get(sent.turnId)?.status).toBe("cancelled");
  });

  it("is called off when its workspace closes first", async () => {
    const { runtime, spawned } = await startingUp();

    const revival = runtime.revive("task_a")!;
    await runtime.disposeWorkspace("/ws");
    await revival.started;

    expect(spawned).toEqual([]);
    expect(store.tasks.get("task_a")!.status).toBe("restored");
  });
});
