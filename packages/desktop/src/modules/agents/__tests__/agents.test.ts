import { describe, it, expect, vi, beforeEach } from "vitest";
import { createLoopbackPair, decodeWidgetContextUri } from "@notefig/agent";
import { FakeAgent } from "../mock-harness";
import type { AgentRuntime } from "../agent-service";
import type { AgentStore } from "../agent-collections";
import {
  AGENT_KV_NAMESPACE,
  splitLeadingQuote,
  trustKey,
  type AgentsApi,
} from "../agents";
import { testAgents } from "@/testing/test-agents";
import { testKv } from "@/testing/test-kv";
import type { KvApi } from "@/modules/kv";
import { BUILT_IN_HARNESSES } from "@notefig/shared/agent";
import { type Hooks } from "@notefig/core";

const harness = BUILT_IN_HARNESSES[0];

// A fresh agent layer per test: nothing carries over between them. Tasks
// are created through the runtime's manager so the facade can reach them.
let runtime: AgentRuntime;
let store: AgentStore;
let agents: AgentsApi;
let hooks: Hooks;

beforeEach(() => {
  ({ runtime, store, agents, hooks } = testAgents());
});

describe("agents facade (Stage 1)", () => {
  it("task(id) actions fail as values for an unknown/disposed task", async () => {
    const handle = agents.task("task_does_not_exist");
    // prompt() is infallible: a missing task returns a handle whose
    // `completed` is already resolved as an error — it never throws.
    const promptHandle = handle.prompt("hi");
    expect(promptHandle.turnId).toEqual(expect.any(String));
    expect(await promptHandle.completed).toEqual({
      status: "error",
      error: expect.any(String),
    });
    expect(await handle.cancel()).toEqual({
      ok: false,
      error: expect.any(String),
    });
    expect(
      handle.respondPermission("req_1", { outcome: { outcome: "cancelled" } }),
    ).toEqual({
      ok: false,
      error: expect.any(String),
    });
    expect(await handle.setConfigOption("mode", "plan")).toEqual({
      ok: false,
      error: expect.any(String),
    });
    expect(handle.autoApprove()).toEqual({ ok: false, error: expect.any(String) });
  });

  it("task(id).prompt() drives the same underlying AgentTask as the raw class", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => ({ stopReason: "end_turn" });

    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);

    const handle = agents.task(task.taskId);
    const outcome = await handle.prompt("hello").completed;
    expect(outcome).toEqual({ status: "completed", stopReason: "end_turn" });
  });

  it("task(id).prompt() forwards options (contextParts) unchanged to the underlying AgentTask", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let promptParams: unknown;
    agent.onPrompt = async (params) => {
      promptParams = params;
      return { stopReason: "end_turn" };
    };

    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);

    const handle = agents.task(task.taskId);
    await handle.prompt("hello", {
      contextParts: [
        { kind: "resource_link", path: "notefig://widget-context/abc123" },
      ],
    }).completed;

    const prompt = (
      promptParams as { prompt: Array<{ type: string; uri?: string }> }
    ).prompt;
    expect(prompt).toEqual(
      expect.arrayContaining([
        { type: "text", text: "hello" },
        {
          type: "resource_link",
          uri: "notefig://widget-context/abc123",
          name: "notefig://widget-context/abc123",
        },
      ]),
    );
  });

  it("task(id).promptFromWidget() sends a resource_link (no framing prose) for a non-empty doc", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let promptParams: unknown;
    agent.onPrompt = async (params) => {
      promptParams = params;
      return { stopReason: "end_turn" };
    };

    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);

    const handle = agents.task(task.taskId);
    await handle.promptFromWidget("expand this section", {
      workspacePath: "/ws",
      path: "notes.md",
      pos: 42,
      isDocEmpty: false,
    }).completed;

    const prompt = (
      promptParams as {
        prompt: Array<{ type: string; text?: string; uri?: string }>;
      }
    ).prompt;
    expect(prompt[0]).toEqual({ type: "text", text: "expand this section" });
    const resourceLink = prompt.find((b) => b.type === "resource_link");
    expect(resourceLink?.uri).toContain("notefig://widget-context?");
    expect(resourceLink?.uri).toContain("path=notes.md");
    expect(resourceLink?.uri).toContain("pos=42");
  });

  it("task(id).compact() and a widget's compact prompt send the harness's command alone", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const prompts: unknown[] = [];
    agent.onPrompt = async (params) => {
      prompts.push(params.prompt);
      return { stopReason: "end_turn" };
    };
    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);
    const handle = agents.task(task.taskId);

    const compacted = handle.compact();
    if ("error" in compacted) throw new Error(compacted.error);
    await compacted.completed;
    // No document context to summarize around: just the command.
    await handle.promptFromWidget(
      "keep the API notes",
      { workspacePath: "/ws", path: "notes.md", pos: 1, isDocEmpty: false },
      { compact: true },
    ).completed;

    expect(prompts).toEqual([
      [
        { type: "text", text: "" },
        { type: "text", text: "/compact" },
      ],
      [
        { type: "text", text: "keep the API notes" },
        { type: "text", text: "/compact" },
      ],
    ]);
  });

  it("task(id).promptFromWidget() quotes a captured reference and carries its range in the URI", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let promptParams: unknown;
    agent.onPrompt = async (params) => {
      promptParams = params;
      return { stopReason: "end_turn" };
    };

    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);

    await agents.task(task.taskId).promptFromWidget("shorten this", {
      workspacePath: "/ws",
      path: "notes.md",
      pos: 42,
      isDocEmpty: false,
      reference: { text: "first line\nsecond line", from: 3, to: 25 },
    }).completed;

    const prompt = (
      promptParams as {
        prompt: Array<{ type: string; text?: string; uri?: string }>;
      }
    ).prompt;
    // The referenced passage leads the prompt as a markdown blockquote.
    expect(prompt[0]).toEqual({
      type: "text",
      text: "> first line\n> second line\n\nshorten this",
    });
    // The URI carries only the capture-time range, never the text.
    const resourceLink = prompt.find((b) => b.type === "resource_link");
    expect(resourceLink?.uri).not.toContain("first");
    expect(decodeWidgetContextUri(resourceLink!.uri!)).toEqual({
      path: "notes.md",
      pos: 42,
      selectedRange: { from: 3, to: 25 },
    });
  });

  it("task(id).promptFromWidget() embeds an empty-doc framing sentence and sends no context parts", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let promptParams: unknown;
    agent.onPrompt = async (params) => {
      promptParams = params;
      return { stopReason: "end_turn" };
    };

    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);

    const handle = agents.task(task.taskId);
    await handle.promptFromWidget("write an intro", {
      workspacePath: "/ws",
      path: "new-doc.md",
      pos: 0,
      isDocEmpty: true,
    }).completed;

    const prompt = (
      promptParams as { prompt: Array<{ type: string; text?: string }> }
    ).prompt;
    expect(prompt).toHaveLength(1);
    expect(prompt[0].type).toBe("text");
    expect(prompt[0].text).toContain("new-doc.md is currently empty");
    expect(prompt[0].text).toContain("write an intro");
  });

  it("turn(id).get() reads the live turn row", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => ({ stopReason: "end_turn" });

    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);
    const { turnId, completed } = task.prompt("hi");
    await completed;

    const row = agents.turn(turnId).get();
    expect(row?.status).toBe("completed");
  });
});

describe("task reachability (MET-163)", () => {
  // The rows below are what this session made of its tasks, so boot
  // reconciliation has already run by the time they appear.
  beforeEach(() => runtime.whenReconciled());

  it("is false for a task that never existed", async () => {
    expect(await agents.task("task_nope").isReachable()).toBe(false);
  });

  it("is true for a restored row a prompt would revive", async () => {
    store.tasks.insert({
      taskId: "task_restored",
      workspacePath: "/ws",
      title: "restored",
      status: "restored",
      harnessId: harness.id,
      sessionId: "sess_1",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    expect(await agents.task("task_restored").isReachable()).toBe(true);
  });

  it("is false once a row has been demoted to unavailable", async () => {
    store.tasks.insert({
      taskId: "task_dead",
      workspacePath: "/ws",
      title: "dead",
      status: "unavailable",
      harnessId: harness.id,
      sessionId: "sess_2",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    expect(await agents.task("task_dead").isReachable()).toBe(false);
  });

  it("is false for a row with no session to resume", async () => {
    store.tasks.insert({
      taskId: "task_sessionless",
      workspacePath: "/ws",
      title: "no session",
      status: "restored",
      harnessId: harness.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    expect(await agents.task("task_sessionless").isReachable()).toBe(false);
  });
});

describe("splitLeadingQuote", () => {
  it("splits a leading blockquote off the prompt", () => {
    expect(splitLeadingQuote("> quoted line\n> second\n\nask me")).toEqual({
      quote: "quoted line\nsecond",
      rest: "ask me",
    });
  });

  it("leaves prompts without a leading quote untouched", () => {
    expect(splitLeadingQuote("ask about > this")).toEqual({
      quote: null,
      rest: "ask about > this",
    });
  });

  it("leaves a mid-prompt quote in the rest", () => {
    expect(splitLeadingQuote("intro\n> not a reference")).toEqual({
      quote: null,
      rest: "intro\n> not a reference",
    });
  });

  it("handles a quote-only prompt", () => {
    expect(splitLeadingQuote("> only quote")).toEqual({
      quote: "only quote",
      rest: "",
    });
  });
});

describe("starting a session from the UI", () => {
  const openAgent = vi.fn();
  // Whether a session has somewhere to run (the web needs a paired machine).
  let runtimeReady: boolean;
  let kv: KvApi;

  beforeEach(() => {
    openAgent.mockClear();
    runtimeReady = true;
    kv = testKv();
    ({ store, agents } = testAgents(
      { kv },
      {
        openAgentTab: openAgent,
        runtimeConnection: {
          connected: () => runtimeReady,
          subscribe: () => () => {},
          explain: () => {},
        },
      },
    ));
  });
  it("starts nothing without a runtime to run on", async () => {
    runtimeReady = false;
    await kv.write(AGENT_KV_NAMESPACE, trustKey("/ws"), true);

    expect(await agents.workspace("/ws").start(harness)).toEqual({
      status: "no-runtime",
    });
    expect(store.tasks.size).toBe(0);
  });

  it("asks for trust first in a workspace that never ran agents", async () => {
    const workspace = agents.workspace("/ws");

    expect(workspace.isTrusted()).toBe(false);
    expect(await workspace.start(harness)).toEqual({ status: "needs-trust" });
    expect(store.tasks.size).toBe(0);
    expect(openAgent).not.toHaveBeenCalled();
  });

  it("the start right after the user grants trust goes through", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const workspace = agents.workspace("/ws-granted");

    workspace.trust();
    const result = await workspace.start(harness);

    expect(result).toEqual({ status: "started", taskId: expect.any(String) });
    await agents.task((result as { taskId: string }).taskId).delete();
    quiet.mockRestore();
  });

  it("once trusted, starts the task and opens its tab on the starting row", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await kv.write(AGENT_KV_NAMESPACE, trustKey("/ws"), true);
    const workspace = agents.workspace("/ws");

    const result = await workspace.start(harness);

    expect(result).toEqual({ status: "started", taskId: expect.any(String) });
    const { taskId } = result as { taskId: string };
    expect(store.tasks.get(taskId)?.workspacePath).toBe("/ws");
    expect(openAgent).toHaveBeenCalledWith(taskId);
    expect(workspace.liveTaskIds()).toContain(taskId);
    await agents.task(taskId).delete();
    quiet.mockRestore();
  });
});
