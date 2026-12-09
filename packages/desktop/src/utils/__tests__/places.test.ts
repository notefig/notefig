import { describe, expect, it } from "vitest";
import type { AgentTaskMeta, AgentTaskRow } from "@/modules/agents/react";
import type { PromptRound } from "@/modules/prompt-rounds";
import type { RecentDocument } from "@/modules/recent-documents";
import type { AttentionItem } from "@/utils/attention";
import { derivePlaces } from "@/utils/places";

const DAY = 24 * 3_600_000;
const TODAY = 10 * DAY;

function session(
  overrides: Partial<AgentTaskRow> & Pick<AgentTaskRow, "taskId">,
): AgentTaskMeta {
  const task: AgentTaskRow = {
    workspacePath: "/ws",
    title: overrides.taskId,
    status: "idle",
    harnessId: "claude-code",
    createdAt: TODAY,
    updatedAt: TODAY + 1,
    ...overrides,
  };
  return {
    task,
    queuedCount: 0,
    isRunning: task.status === "running",
    needsAuth: false,
    isError: false,
    isUnavailable: false,
  };
}

function document(path: string, lastOpenedAt = TODAY + 1): RecentDocument {
  return { path, workspacePath: "/ws", lastOpenedAt, isScratchpad: false };
}

function round(
  overrides: Partial<PromptRound> & Pick<PromptRound, "turnId">,
): PromptRound {
  return {
    taskId: "task_w",
    workspacePath: "/ws",
    documentPath: "/ws/doc.md",
    prompt: `prompt ${overrides.turnId}`,
    status: "completed",
    startedAt: TODAY + 2,
    ...overrides,
  };
}

function item(
  overrides: Partial<AttentionItem> & Pick<AttentionItem, "taskId">,
): AttentionItem {
  return {
    id: `item:${overrides.taskId}:${overrides.turnId ?? ""}`,
    target: { kind: "task", id: overrides.taskId },
    kind: "bau",
    turnId: null,
    since: TODAY + 5,
    workspaceKey: "/ws",
    ...overrides,
  };
}

const NONE = {
  documents: [],
  rounds: [],
  sessions: [],
  runningTurns: [],
  items: [],
  seen: new Map(),
  startOfToday: TODAY,
  limit: 20,
};

describe("derivePlaces", () => {
  it("hangs a document's newest prompts under it, oldest first", () => {
    const places = derivePlaces({
      ...NONE,
      documents: [document("/ws/doc.md")],
      rounds: [
        round({ turnId: "r1", startedAt: TODAY + 2 }),
        round({ turnId: "r2", startedAt: TODAY + 3, status: "error" }),
        round({ turnId: "r3", startedAt: TODAY + 4 }),
      ],
    });
    expect(places.today).toHaveLength(1);
    const [doc] = places.today;
    expect(doc.lines.map((line) => [line.text, line.glyph])).toEqual([
      ["prompt r2", "failed"],
      ["prompt r3", "done"],
    ]);
    // A failure already seen is history, not something waiting.
    expect(doc.state).toBe("quiet");
    expect(places.waiting).toBe(0);
  });

  it("keeps what is running or waiting past the thread's and the list's limits", () => {
    const places = derivePlaces({
      ...NONE,
      documents: [document("/ws/doc.md"), document("/ws/old.md", TODAY - DAY)],
      rounds: [
        round({ turnId: "r1", startedAt: TODAY + 1, status: "running" }),
        round({ turnId: "r2", startedAt: TODAY + 2 }),
        round({ turnId: "r3", startedAt: TODAY + 3 }),
        round({ turnId: "r4", startedAt: TODAY + 4 }),
        round({ turnId: "r5", startedAt: TODAY - DAY, documentPath: "/ws/old.md" }),
      ],
      items: [
        item({
          taskId: "task_w",
          turnId: "r2",
          target: { kind: "document", id: "/ws/doc.md" },
          ask: "question",
          question: "Which?",
        }),
      ],
      limit: 0,
    });
    // The quiet place is trimmed; the waiting one is not.
    expect(places.today.map((place) => place.key)).toEqual(["document:/ws/doc.md"]);
    expect(places.earlier).toEqual([]);
    expect(places.today[0].lines.map((line) => line.key)).toEqual([
      "round:r1",
      "round:r2",
      "round:r3",
      "round:r4",
    ]);
  });

  it("puts a widget's permission on its document's running prompt, not on a session", () => {
    const places = derivePlaces({
      ...NONE,
      documents: [document("/ws/doc.md")],
      rounds: [round({ turnId: "r1", status: "running" })],
      sessions: [session({ taskId: "task_w", status: "running" })],
      runningTurns: [{ taskId: "task_w", turnId: "r1", startedAt: TODAY + 2 }],
      items: [
        item({
          taskId: "task_w",
          turnId: "r1",
          kind: "error",
          ask: "permission",
          permission: {
            id: "p1",
            taskId: "task_w",
            sessionId: "s",
            title: "Edit a.ts",
            options: [],
            status: "pending",
            requestedAt: TODAY + 5,
          },
        }),
      ],
    });
    expect(places.today.map((place) => place.key)).toEqual([
      "document:/ws/doc.md",
    ]);
    const [line] = places.today[0].lines;
    expect(line.glyph).toBe("approval");
    expect(line.text).toBe("Edit a.ts");
    expect(places.today[0].state).toBe("needs-you");
    expect(places.today[0].waitingSince).toBe(TODAY + 5);
    expect(places.waiting).toBe(1);
  });

  it("lists what needs the user first, then by recency, and yesterday's quiet places under Earlier", () => {
    const places = derivePlaces({
      ...NONE,
      documents: [
        document("/ws/new.md", TODAY + 9),
        document("/ws/old.md", TODAY - 5),
      ],
      sessions: [
        session({ taskId: "task_ask", updatedAt: TODAY - DAY }),
        session({ taskId: "task_done", updatedAt: TODAY + 4 }),
      ],
      items: [
        item({
          taskId: "task_ask",
          kind: "error",
          ask: "auth",
          since: TODAY - DAY,
        }),
        item({ taskId: "task_done", turnId: "t", preview: "All green." }),
      ],
    });
    expect(places.today.map((place) => place.key)).toEqual([
      "session:task_ask",
      "session:task_done",
      "document:/ws/new.md",
    ]);
    // What it said is the item's, read with its changed files.
    expect(places.today[1].lines[0]).toMatchObject({
      glyph: "new",
      item: { preview: "All green." },
    });
    expect(places.earlier.map((place) => place.key)).toEqual([
      "document:/ws/old.md",
    ]);
    expect(places.waiting).toBe(1);
  });

  it("shows a running session's turn, and a settled one's last turn", () => {
    const places = derivePlaces({
      ...NONE,
      sessions: [
        session({
          taskId: "task_run",
          status: "running",
          updatedAt: TODAY + 3,
        }),
        session({
          taskId: "task_idle",
          lastSettled: { turnId: "t0", at: TODAY + 1, status: "completed" },
        }),
      ],
      runningTurns: [
        { taskId: "task_run", turnId: "t1", startedAt: TODAY + 3 },
      ],
    });
    const [run, idle] = places.today;
    expect(run).toMatchObject({ state: "live", runningSince: TODAY + 3 });
    expect(run.lines[0]).toMatchObject({
      glyph: "running",
      turn: { turnId: "t1" },
    });
    expect(idle.lines[0]).toMatchObject({
      glyph: "said",
      turn: { turnId: "t0" },
    });
    expect(places.running).toBe(1);
  });

  it("folds a widget's session into its document", () => {
    const places = derivePlaces({
      ...NONE,
      rounds: [round({ turnId: "r1" })],
      sessions: [session({ taskId: "task_w" })],
    });
    expect(places.today.map((place) => place.key)).toEqual([
      "document:/ws/doc.md",
    ]);
  });

  it("has a line per widget, its newest round, and none once the widget is gone", () => {
    const places = derivePlaces({
      ...NONE,
      documents: [document("/ws/doc.md")],
      rounds: [
        // A question and its reply: one widget, one line.
        round({ turnId: "q", blobId: "a", startedAt: TODAY + 2 }),
        round({ turnId: "reply", blobId: "a", startedAt: TODAY + 3 }),
        // Asked, then deleted: its earlier round goes with it.
        round({ turnId: "b1", blobId: "b", startedAt: TODAY + 4 }),
        round({ turnId: "b2", blobId: "b", startedAt: TODAY + 5, left: true }),
      ],
      sessions: [session({ taskId: "task_w" })],
    });
    // The session stays folded into its document.
    expect(places.today.map((place) => place.key)).toEqual(["document:/ws/doc.md"]);
    expect(places.today[0].lines.map((line) => line.text)).toEqual(["prompt reply"]);

    // Still moving, a left round shows until it settles.
    const running = derivePlaces({
      ...NONE,
      rounds: [round({ turnId: "c1", blobId: "c", left: true, status: "running" })],
    });
    expect(running.today[0].lines.map((line) => line.text)).toEqual(["prompt c1"]);

    // Edited and resent while it runs: the first round keeps its line too.
    const resent = derivePlaces({
      ...NONE,
      rounds: [
        round({ turnId: "d1", blobId: "d", startedAt: TODAY + 1, left: true, status: "running" }),
        round({ turnId: "d2", blobId: "d", startedAt: TODAY + 2 }),
      ],
    });
    expect(resent.today[0].lines.map((line) => line.text).sort()).toEqual(["prompt d1", "prompt d2"]);
  });

  it("ranks a session by when its chat was last opened, and lists a widget's session once opened as a chat", () => {
    const rows = {
      ...NONE,
      documents: [document("/ws/doc.md", TODAY + 3)],
      rounds: [round({ turnId: "r1" })],
      sessions: [
        session({ taskId: "task_w", updatedAt: TODAY + 2 }),
        session({ taskId: "task_new", updatedAt: TODAY + 4 }),
        session({ taskId: "task_old", updatedAt: TODAY - 3 * DAY }),
      ],
    };
    expect(derivePlaces(rows).today.map((place) => place.key)).toEqual([
      "session:task_new",
      "document:/ws/doc.md",
    ]);
    const opened = derivePlaces({
      ...rows,
      seen: new Map([
        ["task:task_old", TODAY + 9],
        ["task:task_w", TODAY + 8],
      ]),
    });
    expect(opened.today.map((place) => place.key)).toEqual([
      "session:task_old",
      "session:task_w",
      "session:task_new",
      "document:/ws/doc.md",
    ]);
    expect(opened.earlier).toEqual([]);
  });
});
