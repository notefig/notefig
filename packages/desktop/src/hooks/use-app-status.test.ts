import { describe, expect, it, vi } from "vitest";
import type { AgentTaskMeta } from "@/modules/agents/react";
import type { PromptRound } from "@/modules/prompt-rounds";
import type { RecentDocument } from "@/modules/recent-documents";
import type { AttentionItem } from "@/utils/attention";
import { deriveAppStatus, type AppStatusInputs } from "./use-app-status";

vi.mock("@/utils/intl", () => ({ default: { t: (key: string) => key } }));
vi.mock("@/components/agent/jump-to-task", () => ({ jumpToRound: vi.fn(), jumpToTask: vi.fn() }));


const tabs = { open: vi.fn(() => true), openAgent: vi.fn(), reveal: vi.fn() };

function round(turnId: string, overrides: Partial<PromptRound> = {}): PromptRound {
  return {
    turnId,
    taskId: "task_a",
    workspacePath: "/ws-a",
    documentPath: "/ws-a/notes.md",
    prompt: `prompt ${turnId}`,
    status: "completed",
    startedAt: 1,
    ...overrides,
  };
}

function session(taskId: string, status: AgentTaskMeta["task"]["status"] = "idle"): AgentTaskMeta {
  return {
    task: {
      taskId,
      workspacePath: "/ws-a",
      title: `session ${taskId}`,
      status,
      harnessId: "claude-code",
      createdAt: 1,
      updatedAt: 2,
    },
    queuedCount: 0,
    isRunning: status === "running",
    needsAuth: false,
    isError: false,
    isUnavailable: false,
  };
}

function document(path: string): RecentDocument {
  return { path, workspacePath: "/ws-a", lastOpenedAt: 1, isScratchpad: false };
}

function inputs(overrides: Partial<AppStatusInputs> = {}): AppStatusInputs {
  return {
    host: {
      scratchpads: { createAndOpen: vi.fn() },
      tabs,
      promptWidgets: { findByTask: () => null },
      promptRounds: { collection: { get: () => undefined } },
      openWorkspace: vi.fn(),
      openSettings: vi.fn(),
    },
    rounds: [],
    sessions: [],
    documents: [],
    attention: { items: [], overall: null, byRound: new Map(), byTask: new Map() },
    t: (key) => key,
    ...overrides,
  };
}

describe("deriveAppStatus", () => {
  it("lists only the sections that have rows, in the sidebar's order", () => {
    const status = deriveAppStatus(
      inputs({ rounds: [round("t1")], sessions: [session("task_a")] }),
    );
    expect(status.sections.map((section) => section.id)).toEqual(["prompts", "sessions"]);
    expect(status.attention).toBeNull();
  });

  it("marks rows as the sidebar does: attention outranks status", () => {
    const status = deriveAppStatus(
      inputs({
        rounds: [round("t1", { status: "running" }), round("t2", { status: "error" })],
        sessions: [session("task_a", "running"), session("task_b")],
        documents: [document("/ws-a/notes.md")],
        attention: {
          items: [],
          overall: "error",
          byRound: new Map([["t2", "error"]]),
          byTask: new Map([["task_b", "bau"]]),
        },
      }),
    );
    const [prompts, documents, sessions] = status.sections;
    expect(prompts.entries.map((e) => e.mark)).toEqual(["running", "attention-error"]);
    expect(prompts.entries.map((e) => e.detail)).toEqual(["agentRunning", "agentFailed"]);
    // A document with a round in flight shows it, like its sidebar row.
    expect(documents.entries[0]).toMatchObject({ label: "notes.md", mark: "running" });
    expect(sessions.entries.map((e) => e.mark)).toEqual(["running", "attention-bau"]);
    expect(sessions.entries.map((e) => e.detail)).toEqual(["agentRunning", "ws-a"]);
    expect(status.attention).toBe("attention-error");
  });

  it("lists what the recency cut leaves out under needs-attention, so the dot always has a row", () => {
    const unlisted: AttentionItem = {
      id: "agent:session:task_z",
      target: { kind: "task", id: "task_z" },
      kind: "error",
      taskId: "task_z",
      turnId: null,
      since: 5,
      workspaceKey: "/ws-a",
      task: session("task_z").task,
    };
    const listed: AttentionItem = { ...unlisted, target: { kind: "task", id: "task_a" }, taskId: "task_a" };
    const status = deriveAppStatus(
      inputs({
        sessions: [session("task_a")],
        attention: {
          items: [listed, unlisted],
          overall: "error",
          byRound: new Map(),
          byTask: new Map([["task_a", "error"], ["task_z", "error"]]),
        },
      }),
    );
    expect(status.attention).toBe("attention-error");
    expect(status.sections.map((s) => s.id)).toEqual(["attention", "sessions"]);
    expect(status.sections[0].entries.map((e) => e.label)).toEqual(["session task_z"]);
  });

  it("reads a document's running mark off every live round, not only the listed ones", () => {
    const live = ["t1", "t2", "t3", "t4"].map((id) =>
      round(id, { status: "running", documentPath: `/ws-a/${id}.md` }),
    );
    const status = deriveAppStatus(
      inputs({ rounds: live, documents: [document("/ws-a/t4.md")] }),
    );
    expect(status.sections[0].entries).toHaveLength(3);
    expect(status.sections[1].entries[0].mark).toBe("running");
  });

  it("names the document for a completed prompt instead of a time that would go stale", () => {
    const status = deriveAppStatus(inputs({ rounds: [round("t1")] }));
    expect(status.sections[0].entries[0].detail).toBe("notes.md");
  });

  it("opens entries where the sidebar would", () => {
    const status = deriveAppStatus(
      inputs({ sessions: [session("task_a")], documents: [document("/ws-a/a.md")] }),
    );
    expect(status.sections[0].entries[0].mark).toBe("document");
    status.sections[0].entries[0].activate();
    expect(tabs.open).toHaveBeenCalledWith("/ws-a/a.md", { intent: "replace" });
    status.sections[1].entries[0].activate();
    expect(tabs.openAgent).toHaveBeenCalledWith("task_a");
  });

  it("keeps labels short and ids unique across sections", () => {
    const long = "x".repeat(80);
    const status = deriveAppStatus(
      inputs({ rounds: [round("t1", { prompt: long })], sessions: [session("t1")] }),
    );
    expect(status.sections[0].entries[0].label).toHaveLength(48);
    const ids = [...status.sections.flatMap((s) => s.entries), ...status.actions].map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("offers a scratchpad only with a workspace to put it in, and no rows without tabs", () => {
    const focused = deriveAppStatus(inputs({ rounds: [round("t1")] }));
    expect(focused.actions.map((a) => a.id)).toEqual(["open-workspace", "new-scratchpad", "settings"]);

    const welcome = deriveAppStatus(
      inputs({
        host: {
              scratchpads: null,
          tabs: null,
          promptWidgets: { findByTask: () => null },
          promptRounds: { collection: { get: () => undefined } },
          openWorkspace: vi.fn(),
          openSettings: vi.fn(),
        },
        rounds: [round("t1")],
        attention: { items: [], overall: "bau", byRound: new Map(), byTask: new Map() },
      }),
    );
    expect(welcome.sections).toEqual([]);
    expect(welcome.attention).toBeNull();
    expect(welcome.actions.map((a) => a.id)).toEqual(["open-workspace", "settings"]);
  });
});
