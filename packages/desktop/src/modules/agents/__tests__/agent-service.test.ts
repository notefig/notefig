import { SESSION_COLOR_SLOTS, SESSION_SHAPES } from "@notefig/shared/agent";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createLoopbackPair, type McpEndpoint } from "@notefig/agent";
import { FakeAgent } from "../mock-harness";
import {
  TaskManager,
  type AgentRuntime,
  type AgentRuntimeDeps,
} from "../agent-service";
import type { AgentStore } from "../agent-collections";
import { BUILT_IN_HARNESSES } from "@notefig/shared/agent";
import { APP_DIR_NAME } from "@/utils/app-dir";
import type { AgentTask } from "../agent-service";
import { testAgents, noShell } from "@/testing/test-agents";
import { INITIAL_SYNC_STATE } from "@/modules/sync";
import type { AgentsApi } from "../agents";
import type { Hooks } from "@notefig/core";

// A tiny in-memory disk, consulted only for the devin project config:
// the path a task writes is the one the next read sees, so those tests
// exercise the real read-merge-write round trip while every other
// caller keeps the flat stub responses below.
const configDisk = new Map<string, string>();
const isConfig = (path: string) => path.endsWith("mcp_config.local.json");
type Fs = AgentRuntimeDeps["fs"];
const writeFiles = vi.fn<Fs["writeFiles"]>(async (files) => {
  for (const file of files)
    if (isConfig(file.path)) configDisk.set(file.path, file.content);
  return { succeeded: files.map((f) => f.path), failed: [] };
});
const readFiles = vi.fn<Fs["readFiles"]>(async (paths) => ({
  succeeded: paths.flatMap((p) =>
    isConfig(p)
      ? configDisk.has(p)
        ? [{ path: p, content: configDisk.get(p)! }]
        : []
      : [{ path: p, content: "old contents\n" }],
  ),
  failed: [],
}));
// Not part of what a task is handed; kept on the fake fs so a task that
// ever reached for it would show up in the dispose tests.
const deleteFiles = vi.fn(async (paths: string[]) => {
  for (const path of paths) configDisk.delete(path);
  return { succeeded: paths, failed: [] };
});
// Every McpEndpoint the fake constructs, in order — lets dispose tests
// assert the endpoint's close() ran.
const mcpEndpoints: { close: ReturnType<typeof vi.fn> }[] = [];
// The per-task connection token the real relay mints per endpoint; tests
// set it to prove two tasks in one workspace stay on their own relay.
const relayToken = { value: "tok-1" };

// A fake McpEndpoint: nothing in these tests drives real traffic over the
// MCP channel (that's exercised at the tool-call level via FakeAgent's
// scripted ACP session/update notifications instead), so this just has to
// satisfy attachMcpEndpoint's onRequest + dispose's close. Dumb sync
// constructor, matching createAgentTransport's contract — AgentTask.start()
// calls .start() and reads .mcpServer itself.
function createMcpEndpoint(): McpEndpoint {
  const endpoint = {
    // Shaped like the real relay: a constant command plus per-task
    // args/env (mcp_bridge.rs mints a port and token per endpoint).
    mcpServer: {
      name: "notefig",
      command: "notefig",
      args: ["--relay"],
      env: [{ name: "NOTEFIG_MCP_TOKEN", value: relayToken.value }],
    },
    start: vi.fn(async () => {}),
    onRequest: vi.fn(() => () => {}),
    close: vi.fn(async () => {}),
  };
  mcpEndpoints.push(endpoint);
  return endpoint as unknown as McpEndpoint;
}
// A fresh agent layer per test, over the fakes above. Tasks reach their
// workspace's documents through it, over the same fake fs.
let deps: AgentRuntimeDeps;
let hooks: Hooks;
let store: AgentStore;
let runtime: AgentRuntime;
let agents: AgentsApi;

const harness = BUILT_IN_HARNESSES[0];
const claudeCode = BUILT_IN_HARNESSES.find((h) => h.id === "claude-code")!;

/** Entries for a task in chronological (id) order. */
function entriesFor(taskId: string) {
  return store.entries.toArray
    .filter((e) => e.taskId === taskId)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

function textFor(taskId: string, role: "user" | "assistant"): string {
  return entriesFor(taskId)
    .filter((e) => e.type === role)
    .map((e) => e.text ?? "")
    .join("");
}

function turnFor(taskId: string) {
  return store.turns.toArray
    .filter((t) => t.taskId === taskId)
    .sort((a, b) => (a.turnId < b.turnId ? -1 : 1));
}

function pendingPerms(taskId: string) {
  return store.permissionRequests.toArray
    .filter((r) => r.taskId === taskId && r.status === "pending")
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

function toolEntries(taskId: string) {
  return entriesFor(taskId).filter((e) => e.type === "tool_call");
}

function lastPromptText(params: { prompt: { text?: string }[] }): string {
  return params.prompt[params.prompt.length - 1].text ?? "";
}

/** Fire a prompt (now fire-and-forget) and wait for its turn to settle. */
async function runPrompt(task: AgentTask, text: string): Promise<void> {
  const before = turnFor(task.taskId).length;
  task.prompt(text);
  await vi.waitFor(() => {
    const turns = turnFor(task.taskId);
    expect(turns.length).toBe(before + 1);
    expect(["completed", "error", "cancelled"]).toContain(
      turns[turns.length - 1].status,
    );
  });
}

beforeEach(() => {
  writeFiles.mockClear();
  readFiles.mockClear();
  deleteFiles.mockClear();
  mcpEndpoints.length = 0;
  const fs = {
    readFiles,
    writeFiles,
    deleteFiles,
    moveFile: async () => ({ ok: true as const, value: undefined }),
    getMetadata: async () => ({ succeeded: [], failed: [] }),
  };
  ({ deps, hooks, store, runtime, agents } = testAgents({
    fs,
    proc: {
      runShellCommand: noShell,
      createMcpEndpoint,
      createAgentTransport: () => {
        throw new Error("tasks start through the transport a test passes");
      },
    },
  }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentTask vertical slice", () => {
  it("streams and coalesces an assistant turn", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_params, a) => {
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Hello " },
      });
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "world" },
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "hi");

    expect(textFor(task.taskId, "user")).toBe("hi");
    expect(textFor(task.taskId, "assistant")).toContain("Hello world");
    expect(turnFor(task.taskId)[0].status).toBe("completed");
    expect(turnFor(task.taskId)[0].stopReason).toBe("end_turn");
    // The settle outlives the turn row on the durable task row (attention).
    expect(store.tasks.get(task.taskId)?.lastSettled).toMatchObject({
      turnId: turnFor(task.taskId)[0].turnId,
      status: "completed",
    });
  });

  it("gives each ACP message of a turn its own entry, and coalesces chunks that name none", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const say = (a: FakeAgent, text: string, messageId?: string) =>
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        ...(messageId ? { messageId } : {}),
        content: { type: "text", text },
      });
    agent.onPrompt = async (_params, a) => {
      say(a, "First ", "m1");
      say(a, "reply.\n\n", "m1");
      say(a, "Second reply.\n\n", "m2");
      say(a, "Then a ");
      say(a, "plain one.\n\n");
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "hi");

    const replies = entriesFor(task.taskId)
      .filter((e) => e.type === "assistant")
      .map((e) => e.text?.trim());
    expect(replies).toEqual(["First reply.", "Second reply.\n\nThen a plain one."]);
  });

  it("records unknown session updates as a catch-all entry (D4)", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const info = {
      sessionUpdate: "session_info_update",
      title: "Greeting",
    };
    agent.onPrompt = async (_params, a) => {
      a.update("sess_test", info);
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "hello");

    const unknownEntries = entriesFor(task.taskId).filter(
      (e) => e.type === "unknown",
    );
    expect(unknownEntries).toHaveLength(1);
    expect(unknownEntries[0].text).toBe("session_info_update");
    expect(unknownEntries[0].raw).toEqual(info);
  });

  it("coalesces token-streamed thought chunks into one entry per contiguous run", async () => {
    // Mirrors the real OpenCode transcript shape: a thought streamed as many
    // tiny chunks, a tool call, another thought, then the visible reply —
    // must land as exactly [user, thought, tool_call, thought, assistant].
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const think = (a: FakeAgent, text: string) =>
      a.update("sess_test", {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text },
      });
    agent.onPrompt = async (_params, a) => {
      think(a, "The user ");
      think(a, "is asking ");
      think(a, "about the workspace.");
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "ls",
        kind: "read",
        status: "completed",
      });
      think(a, "Looks like ");
      think(a, "Dante's Inferno.");
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "This is the Inferno workspace." },
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "hi what harness is this?");

    const entries = entriesFor(task.taskId);
    expect(entries.map((e) => e.type)).toEqual([
      "user",
      "thought",
      "tool_call",
      "thought",
      "assistant",
    ]);
    const thoughts = entries
      .filter((e) => e.type === "thought")
      .map((e) => e.text);
    expect(thoughts).toEqual([
      "The user is asking about the workspace.",
      "Looks like Dante's Inferno.",
    ]);
  });

  it("a plan update replaces the turn's plan in place (ACP: the client replaces the entire plan)", async () => {
    // Claude Code's TodoWrite and Devin's task list both re-send the FULL
    // entry list on every change. The spec says the client replaces the
    // plan; stacking one checklist per update leaves the transcript full of
    // stale, contradictory snapshots (the "todo never works" complaint).
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const plan = (a: FakeAgent, statuses: string[]) =>
      a.update("sess_test", {
        sessionUpdate: "plan",
        entries: ["Read", "Edit", "Verify"].map((content, i) => ({
          content,
          priority: "medium",
          status: statuses[i],
        })),
      });
    agent.onPrompt = async (_params, a) => {
      plan(a, ["in_progress", "pending", "pending"]);
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Read",
        kind: "read",
        status: "completed",
      });
      plan(a, ["completed", "in_progress", "pending"]);
      plan(a, ["completed", "completed", "in_progress"]);
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "All done." },
      });
      plan(a, ["completed", "completed", "completed"]);
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "do the thing");

    const entries = entriesFor(task.taskId);
    // One plan entry, where the first update landed; later updates mutate it.
    expect(entries.map((e) => e.type)).toEqual([
      "user",
      "plan",
      "tool_call",
      "assistant",
    ]);
    const planEntry = entries.find((e) => e.type === "plan")!;
    expect(
      (planEntry.plan as { entries: { status: string }[] }).entries.map(
        (e) => e.status,
      ),
    ).toEqual(["completed", "completed", "completed"]);
  });

  it("a plan in a later turn is a new plan entry", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (params, a) => {
      a.update("sess_test", {
        sessionUpdate: "plan",
        entries: [
          { content: lastPromptText(params), priority: "low", status: "pending" },
        ],
      });
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "first");
    await runPrompt(task, "second");
    const plans = entriesFor(task.taskId).filter((e) => e.type === "plan");
    expect(plans).toHaveLength(2);
    expect(new Set(plans.map((p) => p.turnId)).size).toBe(2);
  });

  it("routes agent file writes through the fs it is handed", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_params, a) => {
      await a.request("fs/write_text_file", {
        sessionId: "sess_test",
        path: "/ws/README.md",
        content: "# New title\n",
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "edit the readme");

    expect(writeFiles).toHaveBeenCalledWith([
      { path: "/ws/README.md", content: "# New title\n" },
    ]);
  });

  describe("in a sync workspace someone else is editing", () => {
    /** Sync's answer for each write: refused when it touches "held". */
    const claimWrite = vi.fn(async (_path: string, write: (current: string) => string) =>
      write("held text\n").includes("held") ? null : "Refused: Ada is editing paragraphs of README.md this edit touches. Nothing was written.",
    );
    const gated = () => ({
      ...deps,
      // The rest as the defaults have them, getters unread.
      services: (ws: string) =>
        Object.assign(Object.create(deps.services(ws)) as ReturnType<typeof deps.services>, {
          sync: { state: () => ({ ...INITIAL_SYNC_STATE, setup: "on" as const }), claimWrite },
        }),
    });

    it("turns down a Claude edit to what someone else holds before granting it, and lets others through", async () => {
      const [client, agentSide] = createLoopbackPair();
      const agent = new FakeAgent(agentSide);
      const outcomes: unknown[] = [];
      type Side = Parameters<NonNullable<typeof agent.onPrompt>>[1];
      const ask = (a: Side, rawInput: unknown) =>
        a.request("session/request_permission", {
          sessionId: "sess_test",
          toolCall: { toolCallId: "call_1", title: "Edit README.md", rawInput },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        });
      agent.onPrompt = async (_params, a) => {
        outcomes.push((await ask(a, { file_path: "README.md", old_string: "held", new_string: "mine" })).outcome);
        outcomes.push((await ask(a, { file_path: "README.md", old_string: "text", new_string: "words" })).outcome);
        outcomes.push((await ask(a, { file_path: "/elsewhere/notes.md", content: "x" })).outcome);
        outcomes.push((await ask(a, { command: "ls" })).outcome);
        return { stopReason: "end_turn" };
      };
      const task = new TaskManager(gated(), "/ws").createTask(claudeCode);
      await task.start(() => client);
      task.prompt("edit");
      // A write outside the project, and anything that isn't a write, ask.
      for (const optionId of ["allow", "deny"]) {
        await vi.waitFor(() => expect(pendingPerms(task.taskId)).toHaveLength(1));
        task.respondPermission(pendingPerms(task.taskId)[0].id, {
          outcome: { outcome: "selected", optionId },
        });
      }
      await vi.waitFor(() => expect(turnFor(task.taskId)[0]?.status).toBe("completed"));
      expect(outcomes).toEqual([
        { outcome: "selected", optionId: "deny" },
        { outcome: "selected", optionId: "allow" },
        { outcome: "selected", optionId: "allow" },
        { outcome: "selected", optionId: "deny" },
      ]);
      expect(claimWrite).toHaveBeenCalledWith("/ws/README.md", expect.any(Function));
    });

    it("turns down a Claude edit it can't check against the claims", async () => {
      const [client, agentSide] = createLoopbackPair();
      const agent = new FakeAgent(agentSide);
      let outcome: unknown;
      agent.onPrompt = async (_params, a) => {
        const response = await a.request("session/request_permission", {
          sessionId: "sess_test",
          toolCall: { toolCallId: "call_1", title: "Write README.md", rawInput: { file_path: "README.md", content: "x" } },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        });
        outcome = response.outcome;
        return { stopReason: "end_turn" };
      };
      claimWrite.mockRejectedValueOnce(new Error("permission denied reading README.md"));
      const task = new TaskManager(gated(), "/ws").createTask(claudeCode);
      await task.start(() => client);
      await runPrompt(task, "edit");
      expect(outcome).toEqual({ outcome: "selected", optionId: "deny" });
    });

    it("refuses an ACP write to what someone else holds, writing nothing", async () => {
      const [client, agentSide] = createLoopbackPair();
      const agent = new FakeAgent(agentSide);
      agent.onPrompt = async (_params, a) => {
        await a.request("fs/write_text_file", { sessionId: "sess_test", path: "/ws/README.md", content: "rewritten\n" });
        return { stopReason: "end_turn" };
      };
      claimWrite.mockClear();
      const task = new TaskManager(gated(), "/ws").createTask(harness);
      await task.start(() => client);
      await runPrompt(task, "edit");
      expect(claimWrite).toHaveBeenCalledWith("/ws/README.md", expect.any(Function));
      await expect(claimWrite.mock.results[0]!.value).resolves.toMatch(/^Refused: Ada is editing/);
      expect(writeFiles).not.toHaveBeenCalled();
    });
  });

  /** A harness that asks once, with allow and deny, and records how it
   *  was answered. */
  function askingOnce(title = "Bash: npm test") {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const asked: { outcome?: unknown } = {};
    agent.onPrompt = async (_params, a) => {
      const response = await a.request("session/request_permission", {
        sessionId: "sess_test",
        toolCall: { toolCallId: "call_1", title, rawInput: { command: "npm test" } },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      asked.outcome = response.outcome;
      return { stopReason: "end_turn" };
    };
    return { client, asked };
  }

  it("brings what the harness asks to the user, and answers with their choice", async () => {
    const { client, asked } = askingOnce();
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("run the tests");

    await vi.waitFor(() => expect(pendingPerms(task.taskId)).toHaveLength(1));
    task.respondPermission(pendingPerms(task.taskId)[0].id, {
      outcome: { outcome: "selected", optionId: "allow" },
    });
    await vi.waitFor(() => expect(turnFor(task.taskId)[0]?.status).toBe("completed"));
    expect(asked.outcome).toEqual({ outcome: "selected", optionId: "allow" });
  });

  it("grants on its own from the prompt that says @permissions:auto, until one says ask", async () => {
    const { client, asked } = askingOnce();
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("run the tests", { approval: "auto" });

    await vi.waitFor(() => expect(turnFor(task.taskId)[0]?.status).toBe("completed"));
    expect(asked.outcome).toEqual({ outcome: "selected", optionId: "allow" });
    expect(pendingPerms(task.taskId)).toHaveLength(0);
    expect(store.tasks.get(task.taskId)?.autoApprove).toBe(true);

    task.prompt("and again", { approval: "ask" });
    await vi.waitFor(() => expect(pendingPerms(task.taskId)).toHaveLength(1));
    expect(store.tasks.get(task.taskId)?.autoApprove).toBeUndefined();
  });

  it("sets permissions to auto from an ask: grants it, and asks nothing after", async () => {
    const { client, asked } = askingOnce();
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("run the tests");

    await vi.waitFor(() => expect(pendingPerms(task.taskId)).toHaveLength(1));
    task.autoApprove();
    await vi.waitFor(() => expect(turnFor(task.taskId)[0]?.status).toBe("completed"));
    expect(asked.outcome).toEqual({ outcome: "selected", optionId: "allow" });
    expect(store.tasks.get(task.taskId)?.autoApprove).toBe(true);

    task.prompt("and again");
    await vi.waitFor(() => expect(turnFor(task.taskId)[1]?.status).toBe("completed"));
    expect(pendingPerms(task.taskId)).toHaveLength(0);
  });

  it("publishes a reject-only permission request and settles it via the collection", async () => {
    // A request offering no allow option reaches the user even where the
    // session or project grants on its own.
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let outcome: unknown;
    agent.onPrompt = async (_params, a) => {
      const response = await a.request("session/request_permission", {
        sessionId: "sess_test",
        toolCall: { toolCallId: "call_1", title: "Write README.md" },
        options: [
          { optionId: "deny", name: "Deny", kind: "reject_once" },
          {
            optionId: "deny_always",
            name: "Always Deny",
            kind: "reject_always",
          },
        ],
      });
      outcome = response.outcome;
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("edit");

    await vi.waitFor(() => expect(pendingPerms(task.taskId).length).toBe(1));
    const head = pendingPerms(task.taskId)[0];
    task.respondPermission(head.id, {
      outcome: { outcome: "selected", optionId: "deny" },
    });

    await vi.waitFor(() =>
      expect(turnFor(task.taskId)[0]?.status).toBe("completed"),
    );
    expect(outcome).toEqual({ outcome: "selected", optionId: "deny" });
    // Row left the pending set.
    expect(pendingPerms(task.taskId)).toHaveLength(0);
  });

  it("auto-approves permission requests for our own mcp__notefig__* tools, no UI prompt", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let outcome: unknown;
    agent.onPrompt = async (_params, a) => {
      const response = await a.request("session/request_permission", {
        sessionId: "sess_test",
        toolCall: { toolCallId: "call_1", title: "mcp__notefig__author_blob" },
        options: [
          { optionId: "allow_once", name: "Allow", kind: "allow_once" },
          {
            optionId: "allow_always",
            name: "Always Allow",
            kind: "allow_always",
          },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      outcome = response.outcome;
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "add a question");

    // Granted immediately, once (a lasting grant is the user's to give) —
    // never surfaced as a row to answer.
    expect(outcome).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(pendingPerms(task.taskId)).toHaveLength(0);
  });

  it("cancel resolves pending permissions as cancelled", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let outcome: unknown;
    agent.onPrompt = async (_params, a) => {
      const response = await a.request("session/request_permission", {
        sessionId: "sess_test",
        toolCall: { toolCallId: "call_2", title: "Dangerous op" },
        // Reject-only, so it surfaces to the UI instead of auto-granting.
        options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
      });
      outcome = response.outcome;
      return { stopReason: "cancelled" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("do it");

    await vi.waitFor(() => expect(pendingPerms(task.taskId).length).toBe(1));
    await task.cancel();

    await vi.waitFor(() => expect(outcome).toEqual({ outcome: "cancelled" }));
  });

  it("cancelAndForgetTurn deletes a response-less round's rows, earlier rounds stay (MET-94)", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((r) => (releaseSecond = r));
    let promptCount = 0;
    agent.onPrompt = async () => {
      if (promptCount++ === 0) return { stopReason: "end_turn" };
      // No output before the gate — the user escapes before any response.
      await secondGate;
      return { stopReason: "cancelled" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "keep me");
    const keptEntries = entriesFor(task.taskId).length;

    task.prompt("doomed prompt");
    await vi.waitFor(() =>
      expect(entriesFor(task.taskId).length).toBeGreaterThan(keptEntries),
    );

    await expect(task.cancelAndForgetTurn()).resolves.toBe(true);
    releaseSecond();

    // The aborted round vanished — turn row and entries alike — while the
    // completed first round is untouched.
    expect(turnFor(task.taskId)).toHaveLength(1);
    expect(turnFor(task.taskId)[0].status).toBe("completed");
    expect(entriesFor(task.taskId)).toHaveLength(keptEntries);
    expect(textFor(task.taskId, "user")).toBe("keep me");
  });

  it("cancelAndForgetTurn keeps the round once the agent has responded (MET-94)", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    agent.onPrompt = async (_params, a) => {
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "partial output" },
      });
      await gate;
      return { stopReason: "cancelled" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("interrupted late");
    await vi.waitFor(() =>
      expect(textFor(task.taskId, "assistant")).toBe("partial output"),
    );

    // A response exists — forgetting would hide context the session still
    // holds, so the round stays as a plain cancelled turn.
    await expect(task.cancelAndForgetTurn()).resolves.toBe(false);
    release();

    expect(turnFor(task.taskId)).toHaveLength(1);
    expect(turnFor(task.taskId)[0].status).toBe("cancelled");
    expect(textFor(task.taskId, "user")).toBe("interrupted late");
    expect(textFor(task.taskId, "assistant")).toBe("partial output");
  });

  it("queues prompts sent during a running turn FIFO — none dropped", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const seen: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    let promptCount = 0;
    agent.onPrompt = async (params, _a) => {
      seen.push(lastPromptText(params));
      if (promptCount++ === 0) await firstGate; // hold the first turn open
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    task.prompt("first"); // starts a turn, gated open
    await vi.waitFor(() => expect(seen).toEqual(["first"]));
    task.prompt("second");
    task.prompt("third");
    task.prompt("fourth");
    expect(seen).toEqual(["first"]); // nothing new delivered yet
    releaseFirst();

    await vi.waitFor(() =>
      expect(seen).toEqual(["first", "second", "third", "fourth"]),
    );
  });

  it("prompt({ front: true }) jumps ahead of already-queued prompts", async () => {
    // `front` means "ahead of everything queued, behind whatever is already
    // running" — the running turn was shifted out synchronously when it was
    // sent, so front-insert lands between it and the rest of the queue.
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    agent.onPrompt = async (params) => {
      const text = lastPromptText(params);
      if (text === "first") await gate; // hold the running turn open
      seen.push(text);
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const firstDone = task.prompt("first").completed; // starts running immediately
    const secondDone = task.prompt("second").completed; // queues behind it
    const thirdDone = task.prompt("third", { front: true }).completed; // jumps "second"

    release();
    await Promise.all([firstDone, secondDone, thirdDone]);

    expect(seen).toEqual(["first", "third", "second"]);
  });

  it("renders queued prompts as transcript rows and promotes the same rows to running", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    let promptCount = 0;
    agent.onPrompt = async () => {
      if (promptCount++ === 0) await firstGate;
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("one");
    await vi.waitFor(() =>
      expect(turnFor(task.taskId)[0]?.status).toBe("running"),
    );
    const queuedHandle = task.prompt("two");

    // Entry + turn row exist immediately, with status "queued".
    const queuedRow = store.turns.get(queuedHandle.turnId);
    expect(queuedRow?.status).toBe("queued");
    const userEntries = entriesFor(task.taskId).filter(
      (e) => e.type === "user" && e.turnId === queuedHandle.turnId,
    );
    expect(userEntries).toHaveLength(1);

    releaseFirst();
    await queuedHandle.completed;

    // Promotion reused the same rows (ids stable, no duplicates).
    expect(store.turns.get(queuedHandle.turnId)?.status).toBe(
      "completed",
    );
    expect(
      entriesFor(task.taskId).filter(
        (e) => e.type === "user" && e.turnId === queuedHandle.turnId,
      ),
    ).toHaveLength(1);
  });

  it("cancel() resolves queued prompts cancelled and flips their rows", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = () => new Promise(() => {}); // hold the turn open forever

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("running");
    await vi.waitFor(() =>
      expect(turnFor(task.taskId)[0]?.status).toBe("running"),
    );
    const q1 = task.prompt("queued 1");
    const q2 = task.prompt("queued 2");

    await task.cancel();

    expect(await q1.completed).toEqual({ status: "cancelled" });
    expect(await q2.completed).toEqual({ status: "cancelled" });
    expect(store.turns.get(q1.turnId)?.status).toBe("cancelled");
    expect(store.turns.get(q2.turnId)?.status).toBe("cancelled");
  });

  describe("a prompt sent after a cancel (MET-319)", () => {
    const CANCEL_GRACE_MS = 3_000; // mirrors the module-private constant
    const chunk = (text: string) => ({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    });

    /** A task whose first prompt runs `first`; every later one answers. */
    async function startTask(
      first: (sessionId: string, agent: FakeAgent) => Promise<{ stopReason: string }>,
    ) {
      const [client, agentSide] = createLoopbackPair();
      const agent = new FakeAgent(agentSide);
      const sent: string[] = [];
      agent.onPrompt = (params, a) => {
        sent.push(lastPromptText(params));
        return sent.length === 1
          ? first(params.sessionId, a)
          : Promise.resolve({ stopReason: "end_turn" });
      };
      const task = new TaskManager(deps, "/ws").createTask(harness);
      await task.start(() => client);
      task.prompt("first");
      await vi.waitFor(() => expect(turnFor(task.taskId)[0]?.status).toBe("running"));
      return { task, sent };
    }

    it("waits for the cancelled turn's answer, so its last updates stay out of the next turn", async () => {
      let answer!: () => void;
      const { task, sent } = await startTask(
        (sessionId, a) =>
          new Promise((resolve) => {
            answer = () => {
              a.update(sessionId, chunk("tail of the first"));
              resolve({ stopReason: "cancelled" });
            };
          }),
      );
      await task.cancel();
      const next = task.prompt("second");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent).toEqual(["first"]);

      answer();

      expect(await next.completed).toMatchObject({ status: "completed" });
      expect(sent).toEqual(["first", "second"]);
      const tail = entriesFor(task.taskId).filter((e) => e.text?.includes("tail of the first"));
      expect(tail.every((e) => e.turnId !== next.turnId)).toBe(true);
    });

    it("runs once the grace is up when the harness never answers the cancelled turn", async () => {
      const { task, sent } = await startTask(() => new Promise(() => {}));
      vi.useFakeTimers();
      await task.cancel();
      expect(turnFor(task.taskId)[0].status).toBe("cancelled");
      const next = task.prompt("second");

      await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS - 10);
      expect(sent).toEqual(["first"]);
      await vi.advanceTimersByTimeAsync(20);

      expect(await next.completed).toMatchObject({ status: "completed" });
      expect(sent).toEqual(["first", "second"]);
    });

    it("runs when the harness answers the cancel with an error", async () => {
      let fail!: () => void;
      const { task, sent } = await startTask(
        () => new Promise((_, reject) => (fail = () => reject(new Error("aborted")))),
      );
      await task.cancel();
      const next = task.prompt("second");
      fail();

      expect(await next.completed).toMatchObject({ status: "completed" });
      expect(sent).toEqual(["first", "second"]);
      expect(turnFor(task.taskId)[0].status).toBe("cancelled");
    });
  });

  it("removeQueuedPrompt removes exactly one queued prompt, its rows, and announces the settle", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const seen: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    let promptCount = 0;
    agent.onPrompt = async (params) => {
      seen.push(lastPromptText(params));
      if (promptCount++ === 0) await firstGate;
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("one");
    await vi.waitFor(() => expect(seen).toEqual(["one"]));
    const removed = task.prompt("two");
    const kept = task.prompt("three");

    // Listeners outside the transcript (the persisted prompt round behind
    // the sidebar) learn a turn is over only from the event — deleting the
    // rows tells them nothing (MET-208).
    const settled: { turnId: string; status: string }[] = [];
    const stopListening = hooks.on("agent:turn-settled", (detail) => {
      settled.push({ turnId: detail.turnId, status: detail.status });
    });

    task.removeQueuedPrompt(removed.turnId);

    expect(settled).toEqual([
      { turnId: removed.turnId, status: "cancelled" },
    ]);
    stopListening();
    expect(await removed.completed).toEqual({ status: "cancelled" });
    expect(store.turns.get(removed.turnId)).toBeUndefined();
    expect(
      entriesFor(task.taskId).filter((e) => e.turnId === removed.turnId),
    ).toHaveLength(0);
    // The other queued prompt is untouched and still runs.
    releaseFirst();
    await kept.completed;
    expect(seen).toEqual(["one", "three"]);
  });

  it("keeps parallel tasks isolated", async () => {
    const [clientA, agentA] = createLoopbackPair();
    const [clientB, agentB] = createLoopbackPair();
    const fakeA = new FakeAgent(agentA);
    const fakeB = new FakeAgent(agentB);
    fakeA.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "from A" },
      });
      return { stopReason: "end_turn" };
    };
    fakeB.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "from B" },
      });
      return { stopReason: "end_turn" };
    };

    const manager = new TaskManager(deps, "/ws");
    const taskA = manager.createTask(harness);
    const taskB = manager.createTask(harness);
    await taskA.start(() => clientA);
    await taskB.start(() => clientB);
    await Promise.all([runPrompt(taskA, "a"), runPrompt(taskB, "b")]);

    expect(textFor(taskA.taskId, "assistant")).toContain("from A");
    expect(textFor(taskB.taskId, "assistant")).toContain("from B");
    expect(textFor(taskA.taskId, "assistant")).not.toContain("from B");
  });

  it("marks the turn errored when the transport dies mid-turn", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = () => new Promise(() => {}); // never resolves

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("hang");

    await vi.waitFor(() =>
      expect(turnFor(task.taskId)[0]?.status).toBe("running"),
    );
    await client.close(); // simulate crash

    await vi.waitFor(() =>
      expect(turnFor(task.taskId)[0]?.status).toBe("error"),
    );
  });

  it("marks the task errored when the transport closes while idle", async () => {
    // The idle-close branch of handleTransportClose: no turn is running, so
    // there's nothing to fail — the task itself flips to error.
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => ({ stopReason: "end_turn" });

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "hi"); // task settles to idle
    expect(task.currentStatus).toBe("idle");

    await client.close(); // transport drops with no turn running

    expect(task.currentStatus).toBe("error");
  });

  it("coalesces a tool call's updates into one row by toolCallId", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Write README.md",
        kind: "edit",
        status: "pending",
      });
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "in_progress",
      });
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "edit");

    const tools = toolEntries(task.taskId);
    expect(tools).toHaveLength(1); // one card, not four
    expect(tools[0].toolCall?.status).toBe("completed"); // merged latest state
    expect(tools[0].toolCall?.title).toBe("Write README.md"); // kept from first
  });

  it("merges a failed tool status into the one entry", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Run tests",
        kind: "execute",
        status: "in_progress",
      });
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "failed",
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "test");

    const tools = toolEntries(task.taskId);
    expect(tools).toHaveLength(1);
    expect(tools[0].toolCall?.status).toBe("failed"); // sweep must not override
  });

  it("resolves a tool call left in_progress when the turn ends", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Grep",
        kind: "search",
        status: "in_progress",
      });
      // No completion update — the harness never closes it.
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "find");

    // The turn-end sweep flips the lingering call so it doesn't spin forever.
    expect(toolEntries(task.taskId)[0].toolCall?.status).toBe("completed");
  });

  it("applies a tool_call_update that arrives after the turn ended", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Write README.md",
        kind: "edit",
        status: "in_progress",
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "edit");

    // A late update (no active turn) must still coalesce into the entry.
    task.handleSessionUpdate({
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "failed",
        content: [{ type: "diff", path: "/ws/README.md", newText: "# Hi\n" }],
      },
    } as unknown as Parameters<typeof task.handleSessionUpdate>[0]);

    const tools = toolEntries(task.taskId);
    expect(tools).toHaveLength(1);
    expect(tools[0].toolCall?.status).toBe("failed");
    expect(tools[0].toolCall?.content?.[0]).toMatchObject({ type: "diff" });
  });

  it("applies a terminal update carrying adapter-shaped rawOutput mid-turn", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Run tests",
        kind: "execute",
        status: "in_progress",
      });
      // claude-agent-acp attaches the raw Anthropic tool_result content — an
      // array (or bare string). The 0.4.5 schema rejected non-object values
      // and silently dropped the whole frame (MET-104); the SDK's 1.x schema
      // types rawOutput as `unknown`, so the frame must land as sent.
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        rawOutput: [{ type: "text", text: "ok" }],
      });
      // Hold the turn open until the status lands: the turn-end sweep would
      // otherwise complete the call itself and mask a dropped frame.
      await vi.waitFor(() =>
        expect(toolEntries(task.taskId)[0]?.toolCall?.status).toBe("completed"),
      );
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "test");

    // Passed through verbatim — no repair layer between transport and library.
    expect(toolEntries(task.taskId)[0].toolCall?.rawOutput).toEqual([
      { type: "text", text: "ok" },
    ]);
  });

  it("sweeps turnless straggler tool calls at the next turn end", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => ({ stopReason: "end_turn" });

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "one");

    // A brand-new tool_call with no turn to attach to (adapter straggler
    // after the turn boundary) inserts with turnId "" — the sweep must
    // still close it or it spins forever (MET-104).
    task.handleSessionUpdate({
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "t9",
        title: "Straggler",
        kind: "execute",
        status: "in_progress",
      },
    } as unknown as Parameters<typeof task.handleSessionUpdate>[0]);

    await runPrompt(task, "two");

    const straggler = toolEntries(task.taskId).find(
      (entry) => entry.toolCallId === "t9",
    );
    expect(straggler?.toolCall?.status).toBe("completed");
  });

  it("interleaves text and tool calls in order", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Looking… " },
      });
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Read file",
        kind: "read",
        status: "completed",
      });
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Done." },
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go");

    // user, assistant("Looking… "), tool_call, assistant("Done.") — in order.
    const types = entriesFor(task.taskId).map((e) => e.type);
    expect(types).toEqual(["user", "assistant", "tool_call", "assistant"]);
    const texts = entriesFor(task.taskId)
      .filter((e) => e.type === "assistant")
      .map((e) => e.text);
    expect(texts).toEqual(["Looking… ", "Done."]);
  });

  it("stores the turn failure message on the turn row", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => {
      throw new Error("Authentication required");
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go");

    const turn = turnFor(task.taskId)[0];
    expect(turn.status).toBe("error");
    expect(turn.error).toMatch(/authentication required/i);
  });

  it("halts the drain on an error turn; the rest of the queue stays queued", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const seen: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => (releaseFirst = r));
    agent.onPrompt = async (params) => {
      seen.push(lastPromptText(params));
      await gate; // hold the first turn open so a second can be queued
      throw new Error("Authentication required");
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("one");
    await vi.waitFor(() => expect(seen).toEqual(["one"]));
    const queued = task.prompt("two"); // queues while the (failing) first runs
    releaseFirst();

    await vi.waitFor(() =>
      expect(turnFor(task.taskId)[0]?.status).toBe("error"),
    );
    // The drain halted on the error; "two" was not run and stays visibly queued.
    expect(seen).toEqual(["one"]);
    expect(store.turns.get(queued.turnId)?.status).toBe("queued");
  });

  it("prompt() on a never-started task resolves an error value, never throws", async () => {
    const task = new TaskManager(deps, "/ws").createTask(harness);

    const handle = task.prompt("hello");
    expect(await handle.completed).toEqual({
      status: "error",
      error: expect.stringMatching(/not started/i),
    });
    expect(store.turns.get(handle.turnId)?.status).toBe("error");
  });

  it("ignores an unrendered session update without breaking the turn", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "thinking about it" },
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go");

    expect(turnFor(task.taskId)[0].status).toBe("completed");
    // The thought chunk is not rendered, so no assistant message is created.
    expect(textFor(task.taskId, "assistant")).toBe("");
  });
});

describe("prompt handles (A3, Stage 1)", () => {
  it("resolves the handle when the turn completes", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => ({ stopReason: "end_turn" });

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const handle = task.prompt("hi");
    const outcome = await handle.completed;
    expect(outcome).toEqual({ status: "completed", stopReason: "end_turn" });
  });

  it("resolves every queued prompt's handle — nothing is displaced", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => (releaseFirst = r));
    agent.onPrompt = async (params) => {
      if (lastPromptText(params) === "one") await gate;
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const first = task.prompt("one");
    await vi.waitFor(() =>
      expect(turnFor(task.taskId)[0]?.status).toBe("running"),
    );
    const second = task.prompt("two"); // "one" is already running, so "two" queues
    const third = task.prompt("three"); // …and "three" queues behind it
    releaseFirst();

    expect(await first.completed).toEqual({
      status: "completed",
      stopReason: "end_turn",
    });
    expect(await second.completed).toEqual({
      status: "completed",
      stopReason: "end_turn",
    });
    expect(await third.completed).toEqual({
      status: "completed",
      stopReason: "end_turn",
    });
  });

  it("carries the error message when a turn fails", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => {
      throw new Error("Authentication required");
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const outcome = await task.prompt("go").completed;
    expect(outcome).toEqual({
      status: "error",
      error: expect.stringMatching(/authentication required/i),
    });
  });
});

describe("MCP tool calls (Stage 3.5)", () => {
  it("normalizes an mcp__notefig__* tool name and derives locations from rawInput.path", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "call_1",
        title: "mcp__notefig__author_blob",
        kind: "other",
        status: "pending",
        rawInput: {},
      });
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "call_1",
        status: "completed",
        rawInput: { path: "notes.md", type: "question", id: "question_8f2a" },
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "ask a question");

    const tools = toolEntries(task.taskId);
    expect(tools).toHaveLength(1); // still one coalesced card, not two
    expect(tools[0].toolCall?.title).toBe("author_blob"); // prefix stripped
    expect(tools[0].toolCall?.status).toBe("completed");
    expect(tools[0].toolCall?.locations).toEqual([{ path: "/ws/notes.md" }]);
  });

  it("names a Devin call by the tool in its _meta, not its prose title", async () => {
    // As `devin acp` sends a call to one of our tools (recorded
    // 2026-10-16): named in `_meta` on the first update only.
    const devin = BUILT_IN_HARNESSES.find((h) => h.id === "devin")!;
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "call_1",
        title: "Calling widget_respond from notefig",
        rawInput: { kind: "answer", markdown: "hello" },
        _meta: {
          "cognition.ai/toolName": "mcp__notefig__widget_respond",
          "cognition.ai/eventType": "mcp_tool_call",
          "cognition.ai/inferenceToolName": "mcp_call_tool",
        },
      });
      // Once the call has run, Devin retitles it in the past tense,
      // naming the tool in `_meta` only as the model's own tool.
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "call_1",
        status: "in_progress",
        _meta: { "cognition.ai/inferenceToolName": "mcp__notefig__widget_respond" },
      });
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "call_1",
        title: "Called widget_respond from notefig",
        status: "in_progress",
        _meta: { "cognition.ai/inferenceToolName": "mcp__notefig__widget_respond" },
      });
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "call_1",
        status: "completed",
        _meta: { "cognition.ai/inferenceToolName": "mcp__notefig__widget_respond" },
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(devin);
    await task.start(() => client);
    await runPrompt(task, "answer in the widget");

    const tools = toolEntries(task.taskId);
    expect(tools).toHaveLength(1);
    expect(tools[0].toolCall?.title).toBe("widget_respond");
    expect(tools[0].toolCall?.status).toBe("completed");
  });

  it("keeps previously-derived locations when a later update carries no rawInput.path", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "call_1",
        title: "mcp__notefig__workspace_read_document",
        kind: "read",
        status: "pending",
        rawInput: { path: "notes.md", line: 1 },
      });
      // A bare status flip with no rawInput at all — must not regress locations.
      a.update("sess_test", {
        sessionUpdate: "tool_call_update",
        toolCallId: "call_1",
        status: "completed",
      });
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "read");

    const tools = toolEntries(task.taskId);
    expect(tools[0].toolCall?.locations).toEqual([{ path: "/ws/notes.md" }]);
    expect(tools[0].toolCall?.status).toBe("completed");
  });
});

describe("Stage 4: auth flows", () => {
  const authMethods = [
    {
      id: "claude-login",
      name: "Log in with Claude",
      description: "Run `claude /login` in the terminal",
    },
  ];

  function authScriptedPair(failures: number) {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.initializeResult = {
      protocolVersion: 1,
      agentCapabilities: {},
      authMethods,
    };
    const seen: string[] = [];
    let remainingFailures = failures;
    agent.onPrompt = async (params) => {
      seen.push(lastPromptText(params as { prompt: { text?: string }[] }));
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error("Authentication required");
      }
      return { stopReason: "end_turn" };
    };
    return { client, agent, seen };
  }

  it("an auth-failed turn puts authRequired + methods on the task row", async () => {
    const { client } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go");

    const row = store.tasks.get(task.taskId)!;
    expect(row.authRequired).toBe(true);
    expect(row.authMethods).toEqual(authMethods);
    expect(row.authHint).toBe("Run `claude /login` in the terminal");
  });

  it("authenticate() success retries the held prompt exactly once and clears the block", async () => {
    const { client, seen } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go");

    const result = await task.authenticate("claude-login");
    expect(result).toEqual({ ok: true });

    await vi.waitFor(() => {
      const turns = turnFor(task.taskId);
      expect(turns[turns.length - 1].status).toBe("completed");
    });
    expect(seen).toEqual(["go", "go"]);
    expect(store.tasks.get(task.taskId)?.authRequired).toBe(false);
  });

  it("authenticate() failure is a value; the block stays and nothing retries", async () => {
    const { client, agent, seen } = authScriptedPair(99);
    agent.onAuthenticate = async () => {
      throw new Error("method is out-of-band");
    };
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go");

    const result = await task.authenticate("claude-login");
    expect(result.ok).toBe(false);
    expect(seen).toEqual(["go"]);
    expect(store.tasks.get(task.taskId)?.authRequired).toBe(true);
  });

  it("logIn() runs the harness's login command, and leaves the retry to the runtime (MET-304)", async () => {
    const shell = vi.fn(async () => ({ stdout: "", exitCode: 0 }));
    deps.proc.runShellCommand = shell;
    const { client, seen } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask({
      ...harness,
      loginCommand: "claude auth login",
    });
    await task.start(() => client);
    await runPrompt(task, "go");

    expect(await task.logIn()).toEqual({ ok: true });
    // It waits on the browser: far longer than a probe's shell may run.
    expect(shell).toHaveBeenCalledWith("claude auth login", {
      timeoutMs: expect.any(Number),
    });
    const [[, options]] = shell.mock.calls as unknown as [
      [string, { timeoutMs: number }],
    ];
    expect(options.timeoutMs).toBeGreaterThanOrEqual(60_000);
    // This process holds the old login: the runtime retries on a new one
    // (agent-retry.test.ts).
    expect(seen).toEqual(["go"]);
  });

  it("logIn() that doesn't finish is a value; the block stays and nothing retries", async () => {
    deps.proc.runShellCommand = async () => ({ stdout: "", exitCode: 1 });
    const { client, seen } = authScriptedPair(99);
    const task = new TaskManager(deps, "/ws").createTask({
      ...harness,
      loginCommand: "claude auth login",
    });
    await task.start(() => client);
    await runPrompt(task, "go");

    expect((await task.logIn()).ok).toBe(false);
    expect(seen).toEqual(["go"]);
    expect(store.tasks.get(task.taskId)?.authRequired).toBe(true);
  });

  it("logIn() signs in with the harness's env, so a config dir set there is the one used", async () => {
    const shell = vi.fn(async () => ({ stdout: "", exitCode: 0 }));
    deps.proc.runShellCommand = shell;
    const { client } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask({
      ...harness,
      env: { CLAUDE_CONFIG_DIR: "/home/me/it's here" },
      loginCommand: "claude auth login",
    });
    await task.start(() => client);
    await runPrompt(task, "go");

    await task.logIn();
    expect(shell).toHaveBeenCalledWith(
      `export CLAUDE_CONFIG_DIR='/home/me/it'\\''s here'; claude auth login`,
      expect.anything(),
    );
  });

  // Known limit, accepted: closing the task doesn't stop the login command.
  // The shell has no way to cancel it; its timeout (5 minutes) bounds it.
  it("logIn() isn't stopped by closing the task: the command runs out its timeout, and its failed turn stays", async () => {
    let finish!: () => void;
    const shell = vi.fn(
      () => new Promise<{ stdout: string; exitCode: number }>((resolve) => (finish = () => resolve({ stdout: "", exitCode: 0 }))),
    );
    deps.proc.runShellCommand = shell;
    const { client, seen } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask({
      ...harness,
      loginCommand: "claude auth login",
    });
    await task.start(() => client);
    await runPrompt(task, "go");

    const login = task.logIn();
    await task.dispose();
    expect(shell).toHaveBeenCalledWith(expect.any(String), { timeoutMs: 5 * 60_000 });
    finish();

    expect((await login).ok).toBe(false);
    expect(seen).toEqual(["go"]);
    const turns = turnFor(task.taskId);
    expect(turns[turns.length - 1].status).toBe("error");
  });

  it("logIn() while one runs waits on it: one browser sign-in at a time", async () => {
    let finish!: () => void;
    const shell = vi.fn(
      () => new Promise<{ stdout: string; exitCode: number }>((resolve) => (finish = () => resolve({ stdout: "", exitCode: 0 }))),
    );
    deps.proc.runShellCommand = shell;
    const { client } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask({
      ...harness,
      loginCommand: "claude auth login",
    });
    await task.start(() => client);
    await runPrompt(task, "go");

    const first = task.logIn();
    const second = task.logIn();
    await vi.waitFor(() => expect(shell).toHaveBeenCalledTimes(1));
    finish();
    expect(await Promise.all([first, second])).toEqual([{ ok: true }, { ok: true }]);
    expect(shell).toHaveBeenCalledTimes(1);
  });

  it("logIn() on a harness with no login command runs nothing", async () => {
    const shell = vi.fn(async () => ({ stdout: "", exitCode: 0 }));
    deps.proc.runShellCommand = shell;
    const { client } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask({
      ...harness,
      loginCommand: undefined,
    });
    await task.start(() => client);
    await runPrompt(task, "go");

    expect((await task.logIn()).ok).toBe(false);
    expect(shell).not.toHaveBeenCalled();
    expect(store.tasks.get(task.taskId)?.authRequired).toBe(true);
  });

  it("retryHeldPrompt() runs the held prompt before prompts queued behind the block", async () => {
    const { client, seen } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "one"); // fails with the auth block, held
    task.prompt("two"); // stays queued behind the halted drain

    task.retryHeldPrompt();
    await vi.waitFor(() => {
      expect(seen).toEqual(["one", "one", "two"]);
    });
    expect(store.tasks.get(task.taskId)?.authRequired).toBe(false);
  });

  it("auth retry reuses the original transcript rows — no duplicate user entry or turn", async () => {
    const { client } = authScriptedPair(1);
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go");

    // The failed attempt left exactly one user entry + one errored turn.
    expect(
      entriesFor(task.taskId).filter((e) => e.type === "user"),
    ).toHaveLength(1);
    expect(turnFor(task.taskId)).toHaveLength(1);
    expect(turnFor(task.taskId)[0].status).toBe("error");

    const requeued: unknown[] = [];
    hooks.on("agent:turn-requeued", (detail) => {
      requeued.push(detail);
    });
    task.retryHeldPrompt();
    // Announced, so whatever recorded the turn as ended reopens it.
    expect(requeued).toEqual([
      { taskId: task.taskId, turnId: turnFor(task.taskId)[0].turnId },
    ]);
    await vi.waitFor(() => {
      expect(turnFor(task.taskId)[0].status).toBe("completed");
    });

    // Same rows, promoted — not re-inserted duplicates.
    const userEntries = entriesFor(task.taskId).filter(
      (e) => e.type === "user",
    );
    expect(userEntries).toHaveLength(1);
    expect(userEntries[0].text).toBe("go");
    const turns = turnFor(task.taskId);
    expect(turns).toHaveLength(1);
    expect(turns[0].error).toBeUndefined();
  });

  it("auth retry preserves the held prompt's context parts", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.initializeResult = {
      protocolVersion: 1,
      agentCapabilities: {},
      authMethods,
    };
    const prompts: unknown[][] = [];
    let failed = false;
    agent.onPrompt = async (params) => {
      prompts.push((params as { prompt: unknown[] }).prompt);
      if (!failed) {
        failed = true;
        throw new Error("Authentication required");
      }
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    task.prompt("go", {
      contextParts: [{ kind: "resource_link", path: "/ws/doc.md" }],
    });
    await vi.waitFor(() => {
      expect(turnFor(task.taskId)[0]?.status).toBe("error");
    });

    task.retryHeldPrompt();
    await vi.waitFor(() => {
      expect(turnFor(task.taskId)[0].status).toBe("completed");
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContainEqual({
      type: "resource_link",
      uri: "/ws/doc.md",
      name: "/ws/doc.md",
    });
  });

  it("a dismissed sign-in leaves the queue halted — no retry loop (A5 regression)", async () => {
    const { client, seen } = authScriptedPair(99);
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go");

    // No authenticate, no retry: exactly one attempt was made.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen).toEqual(["go"]);
  });

  it("re-arms the block when the retried prompt fails auth again", async () => {
    const { client, seen } = authScriptedPair(2); // fails twice, then would pass
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "go"); // attempt 1 → auth block armed
    expect(seen).toEqual(["go"]);
    expect(store.tasks.get(task.taskId)?.authRequired).toBe(true);

    const result = await task.authenticate("claude-login");
    expect(result).toEqual({ ok: true }); // the login call itself succeeded

    // …but the retried prompt hit the same wall — the block re-arms rather
    // than clearing, so the user is asked to sign in again.
    await vi.waitFor(() => {
      expect(seen).toEqual(["go", "go"]);
      expect(store.tasks.get(task.taskId)?.authRequired).toBe(true);
    });
  });
});

describe("task updatedAt (last-activity ordering, MET-48)", () => {
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  async function startedTask(manager: TaskManager) {
    const task = manager.createTask(harness);
    const [client, agentSide] = createLoopbackPair();
    new FakeAgent(agentSide);
    await task.start(() => client);
    return task;
  }

  it("insertTaskRow stamps updatedAt", async () => {
    const task = await startedTask(new TaskManager(deps, "/ws"));
    const row = store.tasks.get(task.taskId)!;
    expect(row.updatedAt).toBeGreaterThanOrEqual(row.createdAt);
  });

  it("prompt enqueue bumps updatedAt even when status doesn't change", async () => {
    // An auth block halts the drain, so a new prompt queues without any
    // status transition — the enqueue bump is the only write.
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => {
      throw new Error("Authentication required");
    };
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "one");

    const before = store.tasks.get(task.taskId)!;
    await sleep(10);
    task.prompt("two");
    const after = store.tasks.get(task.taskId)!;
    expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(after.status).toBe(before.status);
  });

  it("prompting an older task lifts its updatedAt past a newer idle task", async () => {
    const manager = new TaskManager(deps, "/ws");
    const older = await startedTask(manager);
    const newer = await startedTask(manager);
    await sleep(10);

    await runPrompt(older, "go");
    const olderRow = store.tasks.get(older.taskId)!;
    const newerRow = store.tasks.get(newer.taskId)!;
    expect(olderRow.updatedAt).toBeGreaterThan(newerRow.updatedAt);
  });
});

describe("Stage 4: per-harness MCP registration", () => {
  const opencodeHarness = BUILT_IN_HARNESSES.find((h) => h.id === "opencode")!;
  const geminiHarness = BUILT_IN_HARNESSES.find((h) => h.id === "gemini-cli")!;
  const devinHarness = BUILT_IN_HARNESSES.find((h) => h.id === "devin")!;
  const claudeHarness = BUILT_IN_HARNESSES.find((h) => h.id === "claude-code")!;
  const DEVIN_CONFIG_PATH = `/ws/${APP_DIR_NAME}/.devin/mcp_config.local.json`;

  beforeEach(() => {
    configDisk.clear();
    relayToken.value = "tok-1";
  });

  it('"session-new" harnesses get the server through session/new.mcpServers', async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const task = new TaskManager(deps, "/ws").createTask(harness); // claude-code
    await task.start(() => client);

    expect(agent.newSessionParams?.mcpServers).toHaveLength(1);
    expect(agent.newSessionParams?.mcpServers?.[0]?.name).toBe("notefig");
  });

  it("writes a plan's files before the harness spawns, and passes its env", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let capturedEnv: Record<string, string> | undefined;
    // devin's dialect is the one that needs both halves; what each dialect
    // PRODUCES is the harness adapters' own business (tested there).
    const task = new TaskManager(deps, "/ws").createTask(devinHarness);
    await task.start(({ extraEnv }) => {
      capturedEnv = extraEnv;
      return client;
    });

    const [written] = writeFiles.mock.calls.at(-1)![0];
    expect(written.path).toBe(DEVIN_CONFIG_PATH);
    expect(JSON.parse(written.content).mcpServers.notefig.command).toBe(
      "notefig",
    );
    expect(capturedEnv).toEqual({
      NOTEFIG_MCP_ARG_0: "--relay",
      NOTEFIG_MCP_TOKEN: "tok-1",
    });
    // A file-carrying plan is registration enough — nothing on the wire.
    expect(agent.newSessionParams?.mcpServers).toEqual([]);
  });

  it("claims the app dir in devin's session so the toolbox sees that file", async () => {
    // Devin assembles the model's tool set from the SESSION's config scopes;
    // a config that is merely on disk connects but never reaches the model.
    // The adapter's sessionParams must therefore reach the ACP wire.
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const task = new TaskManager(deps, "/ws").createTask(devinHarness);
    await task.start(() => client);

    expect(
      (agent.newSessionParams as { additionalDirectories?: string[] })
        ?.additionalDirectories,
    ).toEqual([`/ws/${APP_DIR_NAME}`]);
    expect(DEVIN_CONFIG_PATH.startsWith(`/ws/${APP_DIR_NAME}/`)).toBe(true);
  });

  it("passes an env-only plan through without touching the disk", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let capturedEnv: Record<string, string> | undefined;
    const task = new TaskManager(deps, "/ws").createTask(opencodeHarness);
    await task.start(({ extraEnv }) => {
      capturedEnv = extraEnv;
      return client;
    });

    expect(capturedEnv?.OPENCODE_CONFIG_CONTENT).toBeDefined();
    expect(writeFiles).not.toHaveBeenCalled();
    expect(agent.newSessionParams?.mcpServers).toEqual([]);
  });

  it("puts the server on the wire when the plan says to", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const task = new TaskManager(deps, "/ws").createTask(claudeHarness);
    await task.start(() => client);

    expect(agent.newSessionParams?.mcpServers).toHaveLength(1);
    expect(writeFiles).not.toHaveBeenCalled();
  });

  it("two tasks in one workspace share the file but keep their own relay values", async () => {
    const manager = new TaskManager(deps, "/ws");
    const envs: Record<string, string>[] = [];
    for (const token of ["tok-1", "tok-2"]) {
      relayToken.value = token;
      const [client, agentSide] = createLoopbackPair();
      new FakeAgent(agentSide);
      await manager.createTask(devinHarness).start(({ extraEnv }) => {
        envs.push(extraEnv);
        return client;
      });
    }

    // Same bytes both times — neither task can clobber the other's relay.
    expect(writeFiles.mock.calls.map(([files]) => files[0].content)).toEqual([
      configDisk.get(DEVIN_CONFIG_PATH),
      configDisk.get(DEVIN_CONFIG_PATH),
    ]);
    expect(envs[0].NOTEFIG_MCP_TOKEN).toBe("tok-1");
    expect(envs[1].NOTEFIG_MCP_TOKEN).toBe("tok-2");
  });

  it("an unwritable plan spawns without app tools instead of failing the task", async () => {
    writeFiles.mockResolvedValueOnce({
      succeeded: [],
      failed: [
        {
          path: DEVIN_CONFIG_PATH,
          type: "permission_denied",
          message: "denied",
        },
      ],
    });
    const [client, agentSide] = createLoopbackPair();
    new FakeAgent(agentSide);
    let capturedEnv: Record<string, string> | undefined;
    const task = new TaskManager(deps, "/ws").createTask(devinHarness);
    await task.start(({ extraEnv }) => {
      capturedEnv = extraEnv;
      return client;
    });

    expect(capturedEnv).toEqual({});
    expect(store.tasks.get(task.taskId)?.status).toBe("idle");
  });

  it('"none" harnesses get neither', async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let capturedEnv: Record<string, string> | undefined;
    const task = new TaskManager(deps, "/ws").createTask(geminiHarness);
    await task.start(({ extraEnv }) => {
      capturedEnv = extraEnv;
      return client;
    });

    expect(capturedEnv).toEqual({});
    expect(agent.newSessionParams?.mcpServers).toEqual([]);
  });

  it("normalizes OpenCode's `<server>_<tool>` names like claude's `mcp__` prefix", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_p, a) => {
      a.update("sess_test", {
        sessionUpdate: "tool_call",
        toolCallId: "oc_1",
        title: "notefig_widget_respond",
        kind: "other",
        status: "completed",
        rawInput: { kind: "answer", markdown: "Done." },
      });
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(opencodeHarness);
    await task.start(() => client);
    await runPrompt(task, "ask");

    expect(toolEntries(task.taskId)[0].toolCall?.title).toBe("widget_respond");
  });
});

describe("AgentTask startup timeout (MET-72)", () => {
  const STARTUP_STEP_TIMEOUT_MS = 60_000; // mirrors the module-private constant

  it("a timed-out session/load lands the row on error (not unavailable) and tears down", async () => {
    vi.useFakeTimers();
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onLoadSession = () => new Promise<never>(() => {}); // hang forever

    const task = new TaskManager(deps, "/ws").createTask(harness);
    const startPromise = task
      .start(() => client, { resumeSessionId: "sess_old" })
      .catch((e) => e as Error);

    await vi.advanceTimersByTimeAsync(STARTUP_STEP_TIMEOUT_MS + 10);
    const result = await startPromise;

    expect(result).toBeInstanceOf(Error);
    // A *timed-out* revival is a plain error — distinct from the "unavailable"
    // verdict a REJECTED (evicted-session) load produces.
    expect(task.currentStatus).toBe("error");
    expect(mcpEndpoints.at(-1)!.close).toHaveBeenCalled(); // teardown ran
  });
});

describe("session hydration: buffered replay + manual refresh", () => {
  /** Rows a previous life of the task left behind (workspace close → reopen). */
  function seedOldTranscript(taskId: string): void {
    store.turns.insert({
      turnId: "trn_old",
      taskId,
      sessionId: "sess_old",
      status: "completed",
      stopReason: "end_turn",
      startedAt: 1,
    });
    store.entries.insert({
      id: "evt_old_1",
      taskId,
      turnId: "trn_old",
      type: "user",
      text: "old prompt",
      createdAt: 1,
    });
    store.entries.insert({
      id: "evt_old_2",
      taskId,
      turnId: "trn_old",
      type: "assistant",
      text: "old reply",
      createdAt: 2,
    });
  }

  it("keeps the previous transcript visible while the replay streams, then swaps once", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let release: (() => void) | undefined;
    agent.onLoadSession = async (params, a) => {
      a.update(params.sessionId, {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "replayed prompt" },
      });
      a.update(params.sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "replayed reply" },
      });
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {};
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    seedOldTranscript(task.taskId);
    const started = task.start(() => client, { resumeSessionId: "sess_old" });

    // The replay updates above have streamed in, but the load hasn't
    // resolved: the OLD rows must still be the visible transcript — the old
    // wipe-first order blanked it here (the render-remove-re-add flicker).
    await vi.waitFor(() => expect(release).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(entriesFor(task.taskId).map((e) => e.id)).toEqual([
      "evt_old_1",
      "evt_old_2",
    ]);

    release!();
    await started;

    // One synchronous swap: exactly the replayed transcript, old rows gone.
    const entries = entriesFor(task.taskId);
    expect(entries.map((e) => [e.type, e.text])).toEqual([
      ["user", "replayed prompt"],
      ["assistant", "replayed reply"],
    ]);
    // Replayed entries carry NO createdAt (MET-94).
    expect(entries.map((e) => e.createdAt)).toEqual([undefined, undefined]);
    expect(turnFor(task.taskId).map((t) => t.stopReason)).toEqual(["replay"]);
  });

  it("a replayed history keeps one plan per historical turn", async () => {
    // session/load streams every historical turn through ONE TurnState; a
    // replayed user message is the turn boundary, so the plan bookkeeping
    // must reset there — otherwise turn 2's plan overwrites turn 1's card.
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const plan = (a: FakeAgent, sessionId: string, content: string) =>
      a.update(sessionId, {
        sessionUpdate: "plan",
        entries: [{ content, priority: "medium", status: "completed" }],
      });
    agent.onLoadSession = async (params, a) => {
      a.update(params.sessionId, {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "first" },
      });
      plan(a, params.sessionId, "plan one");
      plan(a, params.sessionId, "plan one revised");
      a.update(params.sessionId, {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "second" },
      });
      plan(a, params.sessionId, "plan two");
      return {};
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client, { resumeSessionId: "sess_old" });

    const entries = entriesFor(task.taskId);
    expect(entries.map((e) => e.type)).toEqual(["user", "plan", "user", "plan"]);
    const plans = entries
      .filter((e) => e.type === "plan")
      .map((e) => (e.plan as { entries: { content: string }[] }).entries[0].content);
    expect(plans).toEqual(["plan one revised", "plan two"]);
  });

  it("a failed session/load keeps the previous transcript readable", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onLoadSession = async (params, a) => {
      // Even partial replay before the failure must not leak into the
      // transcript — the buffer is discarded whole.
      a.update(params.sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "partial replay" },
      });
      throw new Error("session gone");
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    seedOldTranscript(task.taskId);
    await task
      .start(() => client, { resumeSessionId: "sess_old" })
      .catch(() => {});

    expect(task.currentStatus).toBe("unavailable");
    expect(entriesFor(task.taskId).map((e) => e.id)).toEqual([
      "evt_old_1",
      "evt_old_2",
    ]);
  });

  it("refreshFromHarness closes the session and swaps in the fresh load's transcript", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (_params, a) => {
      a.update("sess_test", {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "live reply" },
      });
      return { stopReason: "end_turn" };
    };
    // The harness's store now also holds a turn another process appended.
    agent.onLoadSession = async (params, a) => {
      for (const [type, text] of [
        ["user_message_chunk", "hi"],
        ["agent_message_chunk", "live reply"],
        ["user_message_chunk", "external prompt"],
        ["agent_message_chunk", "external reply"],
      ]) {
        a.update(params.sessionId, {
          sessionUpdate: type,
          content: { type: "text", text },
        });
      }
      return {};
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "hi");

    const result = await task.refreshFromHarness();

    expect(result).toEqual({ ok: true });
    expect(agent.closeSessionParams).toMatchObject({ sessionId: "sess_test" });
    expect(agent.loadSessionParams).toMatchObject({ sessionId: "sess_test" });
    expect(entriesFor(task.taskId).map((e) => [e.type, e.text])).toEqual([
      ["user", "hi"],
      ["assistant", "live reply"],
      ["user", "external prompt"],
      ["assistant", "external reply"],
    ]);
    expect(task.currentStatus).toBe("idle");
    // Still promptable after the re-sync.
    await runPrompt(task, "follow-up");
    expect(turnFor(task.taskId).at(-1)!.status).toBe("completed");
  });

  it("a transport death during session/load never commits the replay", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    // The adapter process dies mid-load but its session/load response line
    // was already written: the service observes the close while the load
    // promise is still about to resolve. A wrapper transport fires the
    // task's close handler (the FIRST onClose registration — the ACP lib
    // subscribes later) without closing the loopback pipe, so the response
    // still arrives afterward.
    let fireClose: (() => void) | undefined;
    const flaky = {
      locus: "local" as const,
      start: () => client.start(),
      send: (line: string) => client.send(line),
      onLine: (cb: (line: string) => void) => client.onLine(cb),
      onClose: (cb: () => void) => {
        fireClose ??= cb;
        return client.onClose(cb);
      },
      close: () => client.close(),
    };
    let releaseLoad: (() => void) | undefined;
    agent.onLoadSession = async (params, a) => {
      a.update(params.sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "partial replay" },
      });
      await new Promise<void>((resolve) => {
        releaseLoad = resolve;
      });
      return {};
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    seedOldTranscript(task.taskId);
    const started = task
      .start(() => flaky, { resumeSessionId: "sess_old" })
      .catch(() => {});

    await vi.waitFor(() => expect(releaseLoad).toBeDefined());
    fireClose!();
    releaseLoad!();
    await started;

    // The staged replay is dropped whole: old transcript intact, no replay
    // turn row, and the task must NOT read as a promptable idle session.
    expect(task.currentStatus).not.toBe("idle");
    expect(entriesFor(task.taskId).map((e) => e.id)).toEqual([
      "evt_old_1",
      "evt_old_2",
    ]);
    expect(turnFor(task.taskId).map((t) => t.turnId)).toEqual(["trn_old"]);
  });

  it("a failed refresh leaves queued prompts queued — never drained into the dead transport", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let promptCount = 0;
    agent.onPrompt = async () => {
      promptCount += 1;
      return { stopReason: "end_turn" };
    };
    // Same flaky-transport shape as the load-death test above: fire the
    // task's close handler (first onClose registration) while the pipe
    // stays open so the load response still arrives.
    let fireClose: (() => void) | undefined;
    const flaky = {
      locus: "local" as const,
      start: () => client.start(),
      send: (line: string) => client.send(line),
      onLine: (cb: (line: string) => void) => client.onLine(cb),
      onClose: (cb: () => void) => {
        fireClose ??= cb;
        return client.onClose(cb);
      },
      close: () => client.close(),
    };
    let releaseLoad: (() => void) | undefined;
    agent.onLoadSession = async () => {
      await new Promise<void>((resolve) => {
        releaseLoad = resolve;
      });
      return {};
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => flaky);
    await runPrompt(task, "hi");
    expect(promptCount).toBe(1);

    const refresh = task.refreshFromHarness();
    await vi.waitFor(() => expect(releaseLoad).toBeDefined());
    // Queued behind the replay turn; must survive the transport death.
    task.prompt("queued during refresh");
    fireClose!();
    releaseLoad!();

    expect(await refresh).toMatchObject({ ok: false });
    expect(promptCount).toBe(1);
    expect(turnFor(task.taskId).at(-1)!.status).toBe("queued");
  });

  it("a session/close rejection degrades to a transcript-only re-sync", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onCloseSession = async () => {
      throw new Error("not implemented");
    };
    agent.onLoadSession = async (params, a) => {
      a.update(params.sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "reloaded" },
      });
      return {};
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const result = await task.refreshFromHarness();

    expect(result).toEqual({ ok: true });
    expect(entriesFor(task.taskId).map((e) => e.text)).toEqual(["reloaded"]);
  });

  it("refreshFromHarness refuses while a turn is running", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let finishTurn: (() => void) | undefined;
    agent.onPrompt = () =>
      new Promise<{ stopReason: string }>((resolve) => {
        finishTurn = () => resolve({ stopReason: "end_turn" });
      });

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("long task");
    await vi.waitFor(() => expect(finishTurn).toBeDefined());

    const result = await task.refreshFromHarness();

    expect(result).toEqual({ ok: false, error: "a turn is in progress" });
    expect(agent.closeSessionParams).toBeNull();
    finishTurn!();
    await vi.waitFor(() =>
      expect(turnFor(task.taskId)[0].status).toBe("completed"),
    );
  });

  it("prompts sent during a refresh queue, run once it completes, and follow the replayed history", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let releaseLoad: (() => void) | undefined;
    // History streams after the prompt below was sent, as when a prompt
    // wakes a sleeping session.
    agent.onLoadSession = async (params, a) => {
      await new Promise<void>((resolve) => {
        releaseLoad = resolve;
      });
      a.update(params.sessionId, {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "replayed prompt" },
      });
      return {};
    };
    const promptedTexts: string[] = [];
    agent.onPrompt = async (params) => {
      promptedTexts.push(lastPromptText(params));
      return { stopReason: "end_turn" };
    };

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const refresh = task.refreshFromHarness();
    await vi.waitFor(() => expect(releaseLoad).toBeDefined());
    task.prompt("sent mid-refresh");
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The prompt queued — the half-torn session must not receive it.
    expect(promptedTexts).toEqual([]);

    releaseLoad!();
    await refresh;
    await vi.waitFor(() => expect(promptedTexts).toEqual(["sent mid-refresh"]));
    // Its queued transcript rows survived the replay commit, after the
    // history it replayed (the transcript is in entry-id order).
    expect(
      entriesFor(task.taskId)
        .filter((e) => e.type === "user")
        .map((e) => e.text),
    ).toEqual(["replayed prompt", "sent mid-refresh"]);
  });
});

describe("AgentTask dispose (MET-72)", () => {
  const opencodeHarness = BUILT_IN_HARNESSES.find((h) => h.id === "opencode")!;

  it("does not spawn after deletion lands during startup (MET-288)", async () => {
    let releaseEndpoint!: () => void;
    const endpoint = createMcpEndpoint();
    vi.mocked(endpoint.start).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseEndpoint = resolve;
        }),
    );
    const createAgentTransport = vi.fn(() => {
      throw new Error("spawned after deletion");
    });
    const layer = testAgents({
      fs: deps.fs,
      proc: {
        runShellCommand: noShell,
        createMcpEndpoint: () => endpoint,
        createAgentTransport,
      },
    });

    const { taskId, started } = layer.runtime.start("/ws", harness);
    await vi.waitFor(() => expect(releaseEndpoint).toBeTypeOf("function"));

    await layer.runtime.delete(taskId);
    releaseEndpoint();
    await started;

    expect(createAgentTransport).not.toHaveBeenCalled();
    expect(layer.store.tasks.get(taskId)).toBeUndefined();
    expect(endpoint.close).toHaveBeenCalled();
  });

  it("treats an ACP request rejected by disposal as a normal stop", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onLoadSession = () => new Promise(() => {});
    const task = new TaskManager(deps, "/ws").createTask(harness);

    const started = task.start(() => client, {
      resumeSessionId: "sess_old",
    });
    await vi.waitFor(() =>
      expect(agent.loadSessionParams).toMatchObject({ sessionId: "sess_old" }),
    );
    await task.dispose();

    await expect(started).resolves.toBeUndefined();
  });

  it("closes the transport and the MCP endpoint", async () => {
    const [client, agentSide] = createLoopbackPair();
    new FakeAgent(agentSide);
    const closeSpy = vi.spyOn(client, "close");
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    await task.dispose();

    expect(closeSpy).toHaveBeenCalled();
    expect(mcpEndpoints.at(-1)!.close).toHaveBeenCalled();
  });

  it("leaves no per-task opencode config behind (none written, none deleted)", async () => {
    const [client, agentSide] = createLoopbackPair();
    new FakeAgent(agentSide);
    const task = new TaskManager(deps, "/ws").createTask(opencodeHarness);
    await task.start(() => client);

    await task.dispose();

    expect(writeFiles).not.toHaveBeenCalled();
    expect(deleteFiles).not.toHaveBeenCalled();
  });
});

describe("session config options (MET-81)", () => {
  const modes = {
    currentModeId: "default",
    availableModes: [
      { id: "default", name: "Default" },
      { id: "plan", name: "Plan" },
    ],
  };

  async function startWithModes() {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.newSessionResult = { sessionId: "sess_cfg", modes };
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    return { task, agent };
  }

  it("writes the session's options to the task row once session/new answers", async () => {
    const { task } = await startWithModes();
    expect(store.tasks.get(task.taskId)?.configOptions).toEqual([
      expect.objectContaining({ id: "mode", currentValue: "default" }),
    ]);
  });

  it("a current_mode_update between turns moves the row's value and creates no entry", async () => {
    const { task, agent } = await startWithModes();
    agent.update("sess_cfg", {
      sessionUpdate: "current_mode_update",
      currentModeId: "plan",
    });
    await vi.waitFor(() =>
      expect(
        store.tasks.get(task.taskId)?.configOptions?.[0].currentValue,
      ).toBe("plan"),
    );
    expect(entriesFor(task.taskId)).toEqual([]);
  });

  it("a current_mode_update during a turn is row state too, never an unknown entry", async () => {
    const { task, agent } = await startWithModes();
    agent.onPrompt = async (params, a) => {
      a.update(params.sessionId, {
        sessionUpdate: "current_mode_update",
        currentModeId: "plan",
      });
      a.update(params.sessionId, {
        sessionUpdate: "available_commands_update",
        availableCommands: [],
      });
      return { stopReason: "end_turn" };
    };
    await runPrompt(task, "go");
    expect(entriesFor(task.taskId).map((e) => e.type)).toEqual(["user"]);
    expect(
      store.tasks.get(task.taskId)?.configOptions?.[0].currentValue,
    ).toBe("plan");
    expect(store.tasks.get(task.taskId)?.commands).toEqual([]);
  });

  it("keeps the commands sent right after session/new, before any turn, and announces them", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const commands = [
      { name: "review", description: "Review the diff", input: null },
      { name: "create-ticket", description: "File a ticket" },
    ];
    agent.commandsAfterNewSession = commands;
    const announced: unknown[] = [];
    hooks.on("agent:catalog", (detail) => {
      announced.push(detail);
    });
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    await vi.waitFor(() =>
      expect(store.tasks.get(task.taskId)?.commands).toEqual(commands),
    );
    expect(entriesFor(task.taskId)).toEqual([]);
    expect(announced).toContainEqual({
      taskId: task.taskId,
      harnessId: harness.id,
      workspacePath: "/ws",
      commands,
    });
  });

  it("announces the session's options whenever they change", async () => {
    const announced: { configOptions?: { currentValue: unknown }[] }[] = [];
    hooks.on("agent:catalog", (detail) => {
      announced.push(detail);
    });
    const { task, agent } = await startWithModes();
    agent.update("sess_cfg", {
      sessionUpdate: "current_mode_update",
      currentModeId: "plan",
    });

    await vi.waitFor(() =>
      expect(
        announced.map((detail) => detail.configOptions?.[0].currentValue),
      ).toEqual(["default", "plan"]),
    );
    expect(announced[0]).toMatchObject({
      taskId: task.taskId,
      harnessId: harness.id,
      workspacePath: "/ws",
    });
  });

  it("setConfigOption switches over the wire and the row follows; a refusal fails as a value", async () => {
    const { task, agent } = await startWithModes();
    expect(await task.setConfigOption("mode", "plan")).toEqual({ ok: true });
    expect(agent.setParams.get("session/set_mode")).toEqual({
      sessionId: "sess_cfg",
      modeId: "plan",
    });
    expect(
      store.tasks.get(task.taskId)?.configOptions?.[0].currentValue,
    ).toBe("plan");

    agent.onSetMode = async () => {
      throw new Error("mode locked");
    };
    expect(await task.setConfigOption("mode", "default")).toEqual({
      ok: false,
      error: "mode locked",
    });
    expect(
      store.tasks.get(task.taskId)?.configOptions?.[0].currentValue,
    ).toBe("plan");
  });
});

describe("a prompt's directives", () => {
  it("switches its settings before its turn, skips one not offered, and places its commands", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.newSessionResult = {
      sessionId: "sess_dir",
      models: {
        currentModelId: "opus",
        availableModels: [
          { modelId: "opus", name: "Opus" },
          { modelId: "sonnet", name: "Sonnet" },
        ],
      },
    };
    const order: string[] = [];
    const setModel = agent.onSetModel;
    agent.onSetModel = async (params, a) => {
      order.push(`model ${params.modelId}`);
      return setModel(params, a);
    };
    let blocks: unknown;
    agent.onPrompt = async (params) => {
      order.push("prompt");
      blocks = params.prompt;
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const { completed } = task.prompt("fix it", {
      config: [
        { category: "model", value: "nope" },
        { category: "model", value: "sonnet" },
      ],
      commands: [{ name: "review" }],
    });
    await completed;

    expect(order).toEqual(["model sonnet", "prompt"]);
    expect(
      store.tasks.get(task.taskId)?.configOptions?.[0].currentValue,
    ).toBe("sonnet");
    // Claude runs a command from the last block only.
    expect(blocks).toEqual([
      { type: "text", text: "fix it" },
      { type: "text", text: "/review" },
    ]);
  });
});

describe("a prompt's directives, stopped", () => {
  it("never sends a prompt whose turn was stopped while its model switched", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.newSessionResult = {
      sessionId: "sess_stop",
      models: {
        currentModelId: "opus",
        availableModels: [
          { modelId: "opus", name: "Opus" },
          { modelId: "sonnet", name: "Sonnet" },
        ],
      },
    };
    let release!: () => void;
    const switching = new Promise<void>((resolve) => (release = resolve));
    const setModel = agent.onSetModel;
    let switchStarted = false;
    agent.onSetModel = async (params, a) => {
      switchStarted = true;
      await switching;
      return setModel(params, a);
    };
    let prompted = false;
    agent.onPrompt = async () => {
      prompted = true;
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const { completed } = task.prompt("fix it", {
      config: [{ category: "model", value: "sonnet" }],
    });
    await vi.waitFor(() => expect(switchStarted).toBe(true));
    await task.cancel();
    release();

    expect((await completed).status).toBe("cancelled");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(prompted).toBe(false);
  });
});

describe("a prompt's directives, the harness gone", () => {
  it("fails only the turn whose model was switching when the harness exited", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.newSessionResult = {
      sessionId: "sess_gone",
      models: {
        currentModelId: "opus",
        availableModels: [
          { modelId: "opus", name: "Opus" },
          { modelId: "sonnet", name: "Sonnet" },
        ],
      },
    };
    let switchStarted = false;
    agent.onSetModel = () => {
      switchStarted = true;
      return new Promise(() => {});
    };
    let prompted = false;
    agent.onPrompt = async () => {
      prompted = true;
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    task.prompt("first", { config: [{ category: "model", value: "sonnet" }] });
    task.prompt("second");
    await vi.waitFor(() => expect(switchStarted).toBe(true));
    await client.close();

    await vi.waitFor(() =>
      expect(turnFor(task.taskId).map((turn) => turn.status)).toEqual(["error", "queued"]),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(turnFor(task.taskId).map((turn) => turn.status)).toEqual(["error", "queued"]);
    expect(prompted).toBe(false);
  });
});

describe("usage (token & cost)", () => {
  const usageUpdate = (used: number, cost?: number) => ({
    sessionUpdate: "usage_update",
    used,
    size: 200_000,
    ...(cost === undefined ? {} : { cost: { amount: cost, currency: "USD" } }),
  });

  function captureUsage() {
    const seen: unknown[] = [];
    hooks.on("agent:usage", (detail) => {
      seen.push(detail);
    });
    return seen;
  }

  it("lands a turn's usage on the turn, the session total and agent:usage", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let prompts = 0;
    agent.onPrompt = async (params, a) => {
      prompts++;
      a.update(params.sessionId, usageUpdate(1000 * prompts, 0.25 * prompts));
      return {
        stopReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 100, totalTokens: 115 },
      };
    };
    const emitted = captureUsage();

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "one");
    await runPrompt(task, "two");

    const turns = turnFor(task.taskId);
    // Cost arrives as a running total; each turn gets its difference.
    expect(turns.map((t) => t.usage?.total.cost?.amount)).toEqual([0.25, 0.25]);
    expect(turns[0].usage?.total.tokens).toEqual({
      input: 10,
      cacheRead: 100,
      cacheWrite: 0,
      output: 5,
      thought: 0,
    });

    const session = store.tasks.get(task.taskId)?.usage;
    expect(session?.turns).toBe(2);
    expect(session?.total.tokens.input).toBe(20);
    expect(session?.total.cost).toEqual({ amount: 0.5, currency: "USD", type: "currency" });
    expect(session?.context).toEqual({ used: 2000, size: 200_000 });

    expect(emitted).toHaveLength(2);
    expect(emitted[0]).toMatchObject({
      taskId: task.taskId,
      turnId: turns[0].turnId,
      workspacePath: "/ws",
      harnessId: harness.id,
    });
    // usage_update is session state, never a transcript entry.
    expect(entriesFor(task.taskId).some((e) => e.type === "unknown")).toBe(false);
  });

  it("a usage_update between turns moves the context fill only", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    agent.update("sess_test", usageUpdate(4242));
    await vi.waitFor(() =>
      expect(store.tasks.get(task.taskId)?.usage?.context).toEqual({
        used: 4242,
        size: 200_000,
      }),
    );
    expect(store.tasks.get(task.taskId)?.usage?.turns).toBe(0);
  });

  it("a turn that reports nothing gets null usage and announces nothing", async () => {
    const [client, agentSide] = createLoopbackPair();
    new FakeAgent(agentSide);
    const emitted = captureUsage();
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "hi");

    expect(turnFor(task.taskId)[0].usage).toBeNull();
    expect(store.tasks.get(task.taskId)?.usage).toBeUndefined();
    expect(emitted).toHaveLength(0);
  });

  it("a turn cut off by its process exiting still counts what it spent", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = (params, a) => {
      a.update(params.sessionId, usageUpdate(1000, 0.4));
      return new Promise(() => {}); // the process dies before it answers
    };
    const emitted = captureUsage();

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("hang");
    await vi.waitFor(() => expect(store.tasks.get(task.taskId)?.usage?.context?.used).toBe(1000));
    await client.close();

    await vi.waitFor(() => expect(emitted).toHaveLength(1));
    const [turn] = turnFor(task.taskId);
    expect(turn.status).toBe("error");
    expect(turn.usage?.total.cost?.amount).toBe(0.4);
  });

  it("a cancelled turn still counts what its late response reports", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    agent.onPrompt = async () => {
      await gate;
      return { stopReason: "cancelled", usage: { inputTokens: 7, outputTokens: 1, totalTokens: 8 } };
    };
    const emitted = captureUsage();

    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);
    task.prompt("stop me");
    await vi.waitFor(() => expect(turnFor(task.taskId)[0]?.status).toBe("running"));
    await task.cancel();
    // The turn settled on the cancel; its response only lands now.
    expect(turnFor(task.taskId)[0].usage).toBeUndefined();
    release();

    await vi.waitFor(() => expect(emitted).toHaveLength(1));
    const [turn] = turnFor(task.taskId);
    expect(turn.status).toBe("cancelled");
    expect(turn.usage?.total.tokens.input).toBe(7);
    expect(store.tasks.get(task.taskId)?.usage?.turns).toBe(1);
  });

  it("Devin: sums each request, subagents included; their context and words stay out", async () => {
    // As recorded (acp-usage-multistep-spike): one usage_update per request,
    // the main agent's sent plain and again tagged root, a subagent's once
    // with its own id; the response holds the last request only.
    const request = (
      agentId: string | null,
      used: number,
      input: number,
      output: number,
      credits: number,
    ) => ({
      sessionUpdate: "usage_update",
      used,
      size: 200_000,
      _meta: {
        "cognition.ai/inputTokens": input,
        "cognition.ai/outputTokens": output,
        "cognition.ai/cachedReadTokens": input - 100,
        "cognition.ai/totalCreditCost": credits,
        ...(agentId ? { "cognition.ai/subagent_context": { parentAgentId: agentId } } : {}),
      },
    });
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async (params, a) => {
      const sid = params.sessionId;
      a.update(sid, request(null, 12_000, 11_900, 200, 1));
      a.update(sid, request("root", 12_000, 11_900, 200, 1));
      a.update(sid, {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "subagent musing" },
        _meta: { "cognition.ai/subagent_context": { parentAgentId: "b25b62a7" } },
      });
      a.update(sid, request("b25b62a7", 2_300, 2_200, 70, 1.5));
      a.update(sid, request(null, 12_200, 12_000, 130, 2));
      a.update(sid, request("root", 12_200, 12_000, 130, 2));
      a.update(sid, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "3" },
      });
      return {
        stopReason: "end_turn",
        usage: { inputTokens: 12_000, outputTokens: 130, cachedReadTokens: 11_900, totalTokens: 12_130 },
        _meta: { "cognition.ai/userMessageId": "m1" },
      };
    };

    const devin = BUILT_IN_HARNESSES.find((h) => h.id === "devin")!;
    const task = new TaskManager(deps, "/ws").createTask(devin);
    await task.start(() => client);
    await runPrompt(task, "count lines with a subagent");

    const [turn] = turnFor(task.taskId);
    expect(turn.usage?.total.tokens).toEqual({
      input: 300,
      cacheRead: 11_800 + 2_100 + 11_900,
      cacheWrite: 0,
      output: 400,
      thought: 0,
    });
    // Credits are its cost: the main agent's running total, 2 at the end.
    const credits = { amount: 2, currency: "devin-credit", type: "credits" };
    expect(turn.usage?.total.cost).toEqual(credits);
    const session = store.tasks.get(task.taskId)?.usage;
    expect(session?.total.cost).toEqual(credits);
    expect(session?.context).toEqual({ used: 12_200, size: 200_000 });
    const texts = entriesFor(task.taskId).map((e) => ("text" in e ? e.text : ""));
    expect(texts.join("|")).not.toContain("subagent musing");
    expect(texts).toContain("3");
  });
});

describe("usage limits", () => {
  it("announces a harness's account limits when they change, quietly otherwise", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const announced: unknown[] = [];
    hooks.on("agent:usage-limits", (detail) => {
      announced.push(detail);
    });
    const task = new TaskManager(deps, "/ws").createTask(harness);
    await task.start(() => client);

    const withLimits = (utilization: number) => ({
      sessionUpdate: "usage_update",
      used: 10,
      size: 100,
      _meta: {
        "_claude/rateLimit": {
          status: "allowed",
          unifiedWindows: { five_hour: { utilization, resetsAt: 1791355200 } },
        },
      },
    });
    agent.update("sess_test", withLimits(0.1));
    agent.update("sess_test", withLimits(0.1));
    agent.update("sess_test", withLimits(0.2));
    agent.update("sess_test", { sessionUpdate: "usage_update", used: 11, size: 100 });

    await vi.waitFor(() => expect(announced).toHaveLength(2));
    expect(announced[1]).toMatchObject({
      taskId: task.taskId,
      harnessId: harness.id,
      limits: { status: "ok", windows: [{ id: "five_hour", utilization: 0.2 }] },
    });
  });
});


describe("session marks (MET-284)", () => {
  it("gives each new session of a workspace a free color and shape, and keeps them", async () => {
    const start = async (workspacePath: string) => {
      const [client, agentSide] = createLoopbackPair();
      new FakeAgent(agentSide);
      const task = runtime.managerFor(workspacePath).createTask(harness);
      await task.start(() => client);
      const row = store.tasks.get(task.taskId);
      return { color: row?.colorSlot, shape: row?.shapeSlot };
    };
    const first = await start("/ws");
    const second = await start("/ws");
    for (const mark of [first, second]) {
      expect(mark.color).toBeGreaterThanOrEqual(0);
      expect(mark.color).toBeLessThan(SESSION_COLOR_SLOTS);
      expect(mark.shape).toBeGreaterThanOrEqual(0);
      expect(mark.shape).toBeLessThan(SESSION_SHAPES);
    }
    // One workspace's sessions never share a color or a shape.
    expect(second.color).not.toBe(first.color);
    expect(second.shape).not.toBe(first.shape);
  });

  it("keeps a revived session's mark", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onLoadSession = async () => ({});
    const task = new TaskManager(deps, "/ws").createTask(harness);
    store.tasks.insert({
      taskId: task.taskId,
      workspacePath: "/ws",
      title: "Investor intro",
      status: "restored",
      harnessId: harness.id,
      sessionId: "sess_old",
      colorSlot: 4,
      shapeSlot: 17,
      createdAt: 1,
      updatedAt: 1,
    });
    await task.start(() => client, { resumeSessionId: "sess_old" });
    expect(store.tasks.get(task.taskId)).toMatchObject({ colorSlot: 4, shapeSlot: 17 });
  });
});

describe("session prompt count (MET-284)", () => {
  it("counts every prompt sent to a session and gives each turn its place", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    const task = runtime.managerFor("/ws").createTask(harness);
    await task.start(() => client);
    await runPrompt(task, "first");
    // A widget's prompt goes through the same queue as a chat prompt.
    agents.task(task.taskId).promptFromWidget("second", {
      workspacePath: "/ws",
      path: "/ws/doc.md",
      pos: 1,
      isDocEmpty: false,
    });
    await vi.waitFor(() => expect(turnFor(task.taskId)).toHaveLength(2));
    expect(turnFor(task.taskId).map((turn) => turn.ordinal)).toEqual([1, 2]);
    expect(store.tasks.get(task.taskId)?.promptCount).toBe(2);
  });

  it("goes on counting from a revived session's count", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onLoadSession = async () => ({});
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    const task = new TaskManager(deps, "/ws").createTask(harness);
    store.tasks.insert({
      taskId: task.taskId,
      workspacePath: "/ws",
      title: "Investor intro",
      status: "restored",
      harnessId: harness.id,
      sessionId: "sess_old",
      promptCount: 4,
      createdAt: 1,
      updatedAt: 1,
    });
    await task.start(() => client, { resumeSessionId: "sess_old" });
    await runPrompt(task, "again");
    expect(turnFor(task.taskId).at(-1)?.ordinal).toBe(5);
    expect(store.tasks.get(task.taskId)?.promptCount).toBe(5);
  });
});

describe("session naming (MET-284)", () => {
  async function startedTask(workspacePath = "/ws") {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    // Through the runtime, so the facade finds it.
    const task = runtime.managerFor(workspacePath).createTask(harness);
    await task.start(() => client);
    return task;
  }

  /** Another session's row in a workspace. */
  function seedSession(taskId: string, title: string, extra: object = {}) {
    store.tasks.insert({
      taskId,
      workspacePath: "/ws",
      title,
      status: "restored",
      harnessId: harness.id,
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    });
  }

  const row = (taskId: string) => store.tasks.get(taskId);

  it("goes by the first prompt until the agent names it, and keeps the name after", async () => {
    const task = await startedTask();
    await runPrompt(task, "> the quoted passage\n\nmake this shorter");
    expect(row(task.taskId)).toMatchObject({ title: "make this shorter" });
    expect(row(task.taskId)?.titleSource).toBeUndefined();

    expect(task.rename("Investor intro rewrite")).toEqual({ ok: true });
    expect(row(task.taskId)).toMatchObject({
      title: "Investor intro rewrite",
      titleSource: "agent",
    });

    await runPrompt(task, "now the closing");
    expect(row(task.taskId)?.title).toBe("Investor intro rewrite");
  });

  it("refuses a second rename, even straight through the facade", async () => {
    const task = await startedTask();
    await runPrompt(task, "make this shorter");
    expect(task.rename("Investor intro")).toEqual({ ok: true });

    const again = agents.task(task.taskId).rename("Something else");
    expect(again.ok).toBe(false);
    expect(!again.ok && again.error).toContain('already named "Investor intro"');
    expect(row(task.taskId)?.title).toBe("Investor intro");
  });

  it("refuses another live session's name in the workspace without spending the rename", async () => {
    seedSession("task_other", "Investor Intro");
    seedSession("task_gone", "Pitch deck", { status: "unavailable" });
    const task = await startedTask();
    await runPrompt(task, "make this shorter");

    const taken = task.rename("investor intro");
    expect(taken.ok).toBe(false);
    expect(!taken.ok && taken.error).toContain('"Investor Intro"');
    expect(row(task.taskId)?.titleSource).toBeUndefined();

    // An unavailable session's name is free, and the rename is still there.
    expect(task.rename("Pitch deck")).toEqual({ ok: true });
  });

  it("allows a name another workspace's session has", async () => {
    seedSession("task_elsewhere", "Investor intro", { workspacePath: "/other" });
    const task = await startedTask();
    expect(task.rename("Investor intro")).toEqual({ ok: true });
  });

  it("keeps the agent's name through a revival and its next prompt", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    agent.onLoadSession = async () => ({});
    agent.onPrompt = async () => ({ stopReason: "end_turn" });
    const task = new TaskManager(deps, "/ws").createTask(harness);
    seedSession(task.taskId, "Investor intro", {
      titleSource: "agent",
      sessionId: "sess_old",
    });
    await task.start(() => client, { resumeSessionId: "sess_old" });
    await runPrompt(task, "make this shorter");
    expect(row(task.taskId)).toMatchObject({
      title: "Investor intro",
      titleSource: "agent",
    });
  });
});

describe("context compaction", () => {
  const compactionUpdate = (status: string, extra: Record<string, unknown> = {}) => ({
    sessionUpdate: "compaction_update",
    compactionId: "cmp_1",
    status,
    ...extra,
  });
  const compaction = (taskId: string) => store.tasks.get(taskId)?.compaction;

  it("takes ACP's compaction updates and shows a compaction only while it runs", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    const seenDuring: unknown[] = [];
    let blocks: unknown;
    let taskId = "";
    agent.onPrompt = async (params, a) => {
      blocks = params.prompt;
      seenDuring.push(compaction(taskId));
      a.update(params.sessionId, compactionUpdate("in_progress"));
      a.update(params.sessionId, compactionUpdate("completed", { summary: [{ type: "text", text: "s" }] }));
      // Claude re-sends its terminal update with token counts: a patch.
      a.update(params.sessionId, compactionUpdate("completed", { _meta: { contextCompaction: { postTokens: 1 } } }));
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(claudeCode);
    taskId = task.taskId;
    await task.start(() => client);
    expect(agent.initializeParams).toMatchObject({
      clientCapabilities: { session: { compaction: {} } },
    });

    const { turnId, completed } = task.prompt("", { compact: true });
    await completed;

    // Compacting from the moment its prompt was sent, gone once done.
    expect(seenDuring).toEqual([{ status: "compacting", turnId }]);
    expect(compaction(taskId)).toBeUndefined();
    expect(blocks).toEqual([
      { type: "text", text: "" },
      { type: "text", text: "/compact" },
    ]);
    // Session state, never an entry of its own: what is left is the line
    // where it finished, with its summary.
    expect(entriesFor(taskId).some((e) => e.type === "unknown")).toBe(false);
    expect(entriesFor(taskId).filter((e) => e.type === "compaction")).toMatchObject([
      { turnId, text: "s" },
    ]);
  });

  it("belongs a compaction the harness runs mid-turn to that turn", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let release!: () => void;
    agent.onPrompt = async (params, a) => {
      a.update(params.sessionId, compactionUpdate("in_progress"));
      await new Promise<void>((resolve) => (release = resolve));
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(claudeCode);
    await task.start(() => client);
    const { turnId, completed } = task.prompt("a long job");
    await vi.waitFor(() =>
      expect(compaction(task.taskId)).toEqual({ status: "compacting", turnId }),
    );
    release();
    await completed;
    // Nothing reported its end, and its turn is over: nothing is compacting.
    expect(compaction(task.taskId)).toBeUndefined();
  });

  it("tells a failed compaction until the next prompt", async () => {
    const [client, agentSide] = createLoopbackPair();
    const agent = new FakeAgent(agentSide);
    let prompts = 0;
    agent.onPrompt = async (params, a) => {
      if (prompts++ === 0) {
        a.update(params.sessionId, compactionUpdate("in_progress"));
        a.update(params.sessionId, compactionUpdate("failed", { error: "Nothing to compact yet" }));
      }
      return { stopReason: "end_turn" };
    };
    const task = new TaskManager(deps, "/ws").createTask(claudeCode);
    await task.start(() => client);
    const { turnId, completed } = task.prompt("", { compact: true });
    await completed;
    expect(compaction(task.taskId)).toEqual({
      status: "failed",
      turnId,
      error: "Nothing to compact yet",
    });
    // Nothing was compacted: no line in the transcript.
    expect(entriesFor(task.taskId).some((e) => e.type === "compaction")).toBe(false);
    await runPrompt(task, "next");
    expect(compaction(task.taskId)).toBeUndefined();
  });

  describe("a compaction that outlives its turn (Devin)", () => {
    const devin = BUILT_IN_HARNESSES.find((h) => h.id === "devin")!;

    async function compactOnDevin() {
      const [client, agentSide] = createLoopbackPair();
      const agent = new FakeAgent(agentSide);
      const prompted: string[] = [];
      agent.onPrompt = async (params, a) => {
        const text = lastPromptText(params);
        prompted.push(text);
        // Devin answers `/compact` at once, then compacts on its own.
        if (text.startsWith("/compact")) {
          a.notify("_cognition.ai/compaction", { status: "started", sessionId: params.sessionId });
        }
        return { stopReason: "end_turn" };
      };
      const task = new TaskManager(deps, "/ws").createTask(devin);
      await task.start(() => client);
      const compact = task.prompt("", { compact: true });
      await compact.completed;
      const next = task.prompt("what next?");
      return { agent, task, prompted, compact, next };
    }

    it("holds the prompts behind it until it reports its end", async () => {
      const { agent, task, prompted, compact, next } = await compactOnDevin();

      expect(compaction(task.taskId)).toEqual({ status: "compacting", turnId: compact.turnId });
      // Still busy: a prompt sent now would cancel the compaction.
      expect(store.tasks.get(task.taskId)?.status).toBe("running");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(prompted).toHaveLength(1);
      expect(store.turns.get(next.turnId)?.status).toBe("queued");

      agent.notify("_cognition.ai/compaction", {
        status: "completed",
        summary: "History saved at /tmp/h.md.\nSummary:\n<summary>\nThe user said hi.\n</summary>",
      });
      await next.completed;
      // Its line lands after its turn, on that turn, with what the summary
      // tags hold.
      expect(entriesFor(task.taskId).filter((e) => e.type === "compaction")).toMatchObject([
        { turnId: compact.turnId, text: "The user said hi." },
      ]);
      expect(prompted).toEqual(["/compact", "what next?"]);
      expect(compaction(task.taskId)).toBeUndefined();
    });

    it("stops it on cancel, and lets the queue go", async () => {
      const { task } = await compactOnDevin();
      await task.cancel();
      expect(compaction(task.taskId)).toBeUndefined();
      expect(store.tasks.get(task.taskId)?.status).toBe("cancelled");
    });
  });
});
