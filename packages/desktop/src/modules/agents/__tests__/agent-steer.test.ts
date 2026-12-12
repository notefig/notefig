import { describe, it, expect, vi, beforeEach } from "vitest";
import { createLoopbackPair } from "@notefig/agent";
import { BUILT_IN_HARNESSES } from "@notefig/shared/agent";
import { FakeAgent } from "../mock-harness";
import type { AgentRuntime, AgentTask } from "../agent-service";
import type { AgentStore } from "../agent-collections";
import type { AgentsApi } from "../agents";
import { testAgents } from "@/testing/test-agents";

const harness = BUILT_IN_HARNESSES[0];

let runtime: AgentRuntime;
let store: AgentStore;
let agents: AgentsApi;

beforeEach(() => {
  ({ runtime, store, agents } = testAgents());
});

type Json = Record<string, unknown>;

/** A harness turn shaped after claude-agent-acp (MET-311 probe): one
 *  message streams; once steered, a late chunk of it, then the reply to the
 *  steer as a message of its own. Ends on a cancel, or on its own when
 *  `release` fires without a steer. */
function steerableAgent(agentSide: ReturnType<typeof createLoopbackPair>[1]) {
  const agent = new FakeAgent(agentSide);
  agent.steering = true;
  const steers: Json[] = [];
  let cancelled: () => void = () => {};
  let release: () => void = () => {};
  const say = (a: FakeAgent, messageId: string, text: string) =>
    a.update("sess_test", {
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text },
    });
  agent.onCancel = () => cancelled();
  agent.onPrompt = async (_params, a) => {
    say(a, "m1", "Working on it.\n\n");
    const ended = new Promise<"cancelled" | "released">((resolve) => {
      cancelled = () => resolve("cancelled");
      release = () => resolve("released");
    });
    const next = await Promise.race([a.nextSteer(), ended]);
    if (next === "cancelled") return { stopReason: "cancelled" };
    if (next === "released") return { stopReason: "end_turn" };
    steers.push(next);
    say(a, "m1", "Still working.\n\n");
    const text = (next.prompt as { text?: string }[])[0]?.text ?? "";
    say(a, "m2", `Steered: ${text}\n\n`);
    return { stopReason: "end_turn" };
  };
  return { agent, steers, release: () => release() };
}

/** Entries for a task in chronological (id) order, as [type, text]. */
function transcript(taskId: string): [string, string][] {
  return store.entries.toArray
    .filter((e) => e.taskId === taskId)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((e) => [e.type, (e.text ?? "").trim()]);
}

function turnsOf(taskId: string) {
  return store.turns.toArray.filter((t) => t.taskId === taskId);
}

async function startTask(agentSide?: ReturnType<typeof createLoopbackPair>) {
  const [client, side] = agentSide ?? createLoopbackPair();
  const task = runtime.managerFor("/ws").createTask(harness);
  await task.start(() => client);
  return { task, side };
}

/** Send a prompt and wait until its turn runs and the harness answered. */
async function runningTurn(task: AgentTask) {
  const handle = task.prompt("go");
  await vi.waitFor(() =>
    expect(transcript(task.taskId)).toContainEqual(["assistant", "Working on it."]),
  );
  return handle;
}

describe("steerOrPrompt (MET-311)", () => {
  it("steers into the running turn: a plain user entry, no turn of its own, counted as a prompt", async () => {
    const [client, agentSide] = createLoopbackPair();
    const { steers } = steerableAgent(agentSide);
    const { task } = await startTask([client, agentSide]);
    const first = await runningTurn(task);

    const steered = task.steerOrPrompt("turn left");
    expect(steered.turnId).toBe(first.turnId);
    await expect(steered.completed).resolves.toEqual({
      status: "completed",
      stopReason: "end_turn",
    });
    await expect(first.completed).resolves.toMatchObject({ status: "completed" });

    expect(steers).toHaveLength(1);
    expect(steers[0]).toMatchObject({
      prompt: [{ type: "text", text: "turn left" }],
      _meta: { steering: { idleBehavior: "promptRequired" } },
    });
    // The interrupted message keeps its late chunk; the reply comes below.
    expect(transcript(task.taskId)).toEqual([
      ["user", "go"],
      ["assistant", "Working on it.\n\nStill working."],
      ["user", "turn left"],
      ["assistant", "Steered: turn left"],
    ]);
    expect(turnsOf(task.taskId)).toHaveLength(1);
    const userEntries = store.entries.toArray.filter(
      (e) => e.taskId === task.taskId && e.type === "user",
    );
    expect(new Set(userEntries.map((e) => e.turnId))).toEqual(new Set([first.turnId]));
    expect(store.tasks.get(task.taskId)?.promptCount).toBe(2);
  });

  it("is exactly prompt when nothing is running", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.steering = true;
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    const { task } = await startTask([client, agentSide]);

    const handle = task.steerOrPrompt("hello");
    await expect(handle.completed).resolves.toMatchObject({ status: "completed" });
    expect(turnsOf(task.taskId)).toHaveLength(1);
    expect(turnsOf(task.taskId)[0].turnId).toBe(handle.turnId);
  });

  it("queues on a harness that doesn't steer, without asking it to", async () => {
    const [client, agentSide] = createLoopbackPair();
    const { agent, release } = steerableAgent(agentSide);
    agent.steering = false;
    const onSteer = vi.fn(agent.onSteer);
    agent.onSteer = onSteer;
    const { task } = await startTask([client, agentSide]);
    await runningTurn(task);

    const queued = task.steerOrPrompt("later please");
    expect(turnsOf(task.taskId)).toHaveLength(2);
    expect(turnsOf(task.taskId).find((t) => t.turnId === queued.turnId)?.status).toBe(
      "queued",
    );
    release();
    await vi.waitFor(() => expect(transcript(task.taskId)).toContainEqual(["user", "later please"]));
    expect(onSteer).not.toHaveBeenCalled();
  });

  it.each([
    ["promptRequired", async () => ({ outcome: "promptRequired", reason: "noRunningTurn" })],
    ["an error", async () => {
      throw new Error("session ended");
    }],
  ])("falls back to a queued turn when the harness answers %s", async (_label, onSteer) => {
    const [client, agentSide] = createLoopbackPair();
    const { agent, release } = steerableAgent(agentSide);
    agent.onSteer = onSteer;
    const { task } = await startTask([client, agentSide]);
    const first = await runningTurn(task);

    const handle = task.steerOrPrompt("turn left");
    // Its own turn, queued behind the running one; nothing left on the first.
    await vi.waitFor(() => expect(turnsOf(task.taskId)).toHaveLength(2));
    const onFirst = store.entries.toArray.filter(
      (e) => e.turnId === first.turnId && e.type === "user",
    );
    expect(onFirst.map((e) => e.text)).toEqual(["go"]);
    expect(store.tasks.get(task.taskId)?.promptCount).toBe(2);

    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    release();
    await expect(handle.completed).resolves.toMatchObject({ status: "completed" });
    expect(transcript(task.taskId).filter(([type]) => type === "user")).toEqual([
      ["user", "go"],
      ["user", "turn left"],
    ]);
  });

  it.each([
    ["a setting", { config: [{ category: "model", value: "fast" }] }],
    ["an approval", { approval: "auto" as const }],
    ["a command", { commands: [{ name: "review" }] }],
    ["a compaction", { compact: true }],
  ])("queues a message carrying %s, which only a turn's start applies", async (_label, extras) => {
    const [client, agentSide] = createLoopbackPair();
    const { agent, release } = steerableAgent(agentSide);
    const onSteer = vi.fn(agent.onSteer);
    agent.onSteer = onSteer;
    const { task } = await startTask([client, agentSide]);
    await runningTurn(task);

    task.steerOrPrompt("with a directive", extras);
    expect(turnsOf(task.taskId)).toHaveLength(2);
    expect(onSteer).not.toHaveBeenCalled();
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    release();
  });

  it("queues while the session compacts", async () => {
    const [client, agentSide] = createLoopbackPair();
    const { agent, release } = steerableAgent(agentSide);
    const onSteer = vi.fn(agent.onSteer);
    agent.onSteer = onSteer;
    const { task } = await startTask([client, agentSide]);
    await runningTurn(task);
    store.tasks.update(task.taskId, (draft) => {
      draft.compaction = { status: "compacting" } as typeof draft.compaction;
    });

    task.steerOrPrompt("hold on");
    expect(turnsOf(task.taskId)).toHaveLength(2);
    expect(onSteer).not.toHaveBeenCalled();
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    release();
  });

  it("a cancel after a steer ends the whole turn, and the queue behind it runs", async () => {
    const [client, agentSide] = createLoopbackPair();
    const { agent } = steerableAgent(agentSide);
    // Take the steer but keep working, so the cancel finds the turn running.
    agent.onSteer = async () => ({ outcome: "injected" });
    const { task } = await startTask([client, agentSide]);
    const first = await runningTurn(task);

    const steered = task.steerOrPrompt("turn left");
    await vi.waitFor(() =>
      expect(store.tasks.get(task.taskId)?.promptCount).toBe(2),
    );
    await task.cancel();

    // The steered message ends as its turn does, and the task can go on.
    const outcome = await first.completed;
    await expect(steered.completed).resolves.toEqual(outcome);
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    await expect(task.steerOrPrompt("after").completed).resolves.toMatchObject({
      status: "completed",
      stopReason: "end_turn",
    });
  });
});

describe("the agents facade", () => {
  it("steerOrPrompt steers; prompt, promptFromWidget and compact queue, even on a steering harness", async () => {
    const [client, agentSide] = createLoopbackPair();
    const { agent, steers, release } = steerableAgent(agentSide);
    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);
    const handle = agents.task(task.taskId);
    const first = handle.prompt("go");
    await vi.waitFor(() =>
      expect(transcript(task.taskId)).toContainEqual(["assistant", "Working on it."]),
    );

    handle.prompt("queued from the chat's old path");
    handle.promptFromWidget("from a widget", {
      workspacePath: "/ws",
      path: "doc.md",
      pos: 1,
      isDocEmpty: false,
    });
    handle.compact();
    expect(turnsOf(task.taskId)).toHaveLength(4);
    expect(steers).toHaveLength(0);

    const steered = handle.steerOrPrompt("turn left");
    await vi.waitFor(() => expect(steers).toHaveLength(1));
    expect(turnsOf(task.taskId)).toHaveLength(4);
    expect(steered.turnId).toBe(first.turnId);
    // The queued turns run on after it.
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    release();
  });
});
