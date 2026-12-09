import { describe, expect, it } from "vitest";
import type {
  AgentPermissionRequestRow,
  AgentTaskRow,
  AgentTurn,
} from "@/modules/agents/agent-collections";
import {
  permissionNotifications,
  sessionNotifications,
} from "@/modules/agents/agent-notifications";
import type { NotificationRow } from "@/modules/notifications";
import type { PromptRoundRow } from "@/modules/prompt-rounds";
import { roundNotifications } from "@/modules/prompt-rounds/round-notifications";
import { attentionOf, attentionReason, mostPressing } from "@/utils/attention";
import { seenKey } from "@/modules/seen";

/** The three kinds over the rows, read as attention: the whole path from
 *  the facts to what Everything shows. */
function deriveAttention(rows: {
  tasks: AgentTaskRow[];
  rounds: PromptRoundRow[];
  runningTurns: Pick<AgentTurn, "taskId" | "turnId">[];
  settledTurns?: Pick<AgentTurn, "taskId" | "turnId" | "settledAt">[];
  openWorkspaceKeys: ReadonlySet<string>;
  pendingPermissions: AgentPermissionRequestRow[];
  seen: ReadonlyMap<string, number>;
}) {
  const tasks = new Map(rows.tasks.map((t) => [t.taskId, t]));
  const running = new Map(rows.runningTurns.map((t) => [t.taskId, t.turnId]));
  const roundIds = new Set(rows.rounds.map((r) => r.turnId));
  const turns = [
    ...rows.runningTurns.map((t) => ({ ...t, status: "running" })),
    ...(rows.settledTurns ?? []).map((t) => ({ ...t, status: "completed" })),
  ] as AgentTurn[];
  const as = <K extends NotificationRow["kind"]>(kind: K) =>
    (draft: { key: string }) => ({ ...draft, kind, id: `${kind}:${draft.key}` }) as NotificationRow;
  const notifications = [
    ...permissionNotifications({
      requests: rows.pendingPermissions,
      tasks,
      runningTurnOf: (taskId) => running.get(taskId) ?? null,
      roundOf: (turnId) => rows.rounds.find((r) => r.turnId === turnId),
    }).map(as("agent:permission")),
    ...sessionNotifications({
      tasks: rows.tasks,
      turns,
      isWidgetTurn: (turnId) => roundIds.has(turnId),
      seen: rows.seen,
    }).map(as("agent:session")),
    ...roundNotifications(rows).map(as("prompt-round")),
  ];
  return attentionOf({
    notifications,
    tasks,
    permissions: new Map(rows.pendingPermissions.map((p) => [p.id, p])),
  });
}

function task(
  overrides: Partial<AgentTaskRow> & Pick<AgentTaskRow, "taskId">,
): AgentTaskRow {
  return {
    workspacePath: "/ws-a",
    title: overrides.taskId,
    status: "idle",
    harnessId: "claude-code",
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function round(
  overrides: Partial<PromptRoundRow> & Pick<PromptRoundRow, "turnId">,
): PromptRoundRow {
  return {
    taskId: "task_w",
    workspaceKey: "/ws-a",
    documentPath: "/ws-a/doc.md",
    prompt: "p",
    status: "completed",
    startedAt: 1,
    settledAt: 10,
    ...overrides,
  };
}

function permission(id: string, taskId: string, requestedAt = 1): AgentPermissionRequestRow {
  return { id, taskId, sessionId: "s", title: `allow ${id}`, options: [], status: "pending", requestedAt };
}

const seenAt = (entries: [string, number][]) => new Map(entries);
const EMPTY = {
  tasks: [],
  rounds: [],
  runningTurns: [],
  openWorkspaceKeys: new Set(["/ws-a"]),
  pendingPermissions: [],
  seen: seenAt([]),
};

describe("deriveAttention", () => {
  it("is empty with nothing to show", () => {
    const attention = deriveAttention(EMPTY);
    expect(attention.items).toEqual([]);
    expect(attention.overall).toBeNull();
  });

  it("a finished turn is bau, a failed one is error, and looking clears both", () => {
    const tasks = [
      task({ taskId: "task_done", lastSettled: { turnId: "t1", at: 10, status: "completed" } }),
      task({ taskId: "task_bad", status: "error", lastSettled: { turnId: "t2", at: 10, status: "error" } }),
    ];
    const unseen = deriveAttention({ ...EMPTY, tasks });
    expect(unseen.byTask.get("task_done")).toBe("bau");
    expect(unseen.byTask.get("task_bad")).toBe("error");
    expect(unseen.overall).toBe("error");

    const seen = deriveAttention({
      ...EMPTY,
      tasks,
      seen: seenAt([
        [seenKey({ kind: "task", id: "task_done" }), 10],
        [seenKey({ kind: "task", id: "task_bad" }), 11],
      ]),
    });
    expect(seen.items).toEqual([]);
  });

  it("a finished turn is not news once the session has started another", () => {
    // The title and the row must agree: a running session shows its orb,
    // so its stale completion must not mark the section either. A failure
    // is what the new turn follows, and still stands.
    const done = { turnId: "t1", at: 10, status: "completed" as const };
    const failed = { turnId: "t1", at: 10, status: "error" as const };
    const attention = deriveAttention({
      ...EMPTY,
      tasks: [
        task({ taskId: "task_moved_on", status: "running", lastSettled: done }),
        task({ taskId: "task_reviving", status: "starting", lastSettled: done }),
        task({ taskId: "task_retrying", status: "running", lastSettled: failed }),
      ],
    });
    expect([...attention.byTask]).toEqual([["task_retrying", "error"]]);
  });

  it("a new message puts the session back into running; the next settle marks it again", () => {
    // A completes while the user is away; B, sent behind it, runs and
    // completes; the user opens the session. While B runs the session is
    // running — that is the truth the row shows — and B's settle marks the
    // session again. The mark is per session ("something settled here
    // since you looked"), so A is not lost: opening the session shows both.
    const a = { turnId: "tA", at: 10, status: "completed" as const };
    const b = { turnId: "tB", at: 20, status: "completed" as const };
    const looked = seenAt([[seenKey({ kind: "task", id: "task_1" }), 5]]);
    const mark = (t: AgentTaskRow) =>
      deriveAttention({ ...EMPTY, tasks: [t], seen: looked }).byTask.get("task_1") ?? null;

    expect(mark(task({ taskId: "task_1", status: "idle", lastSettled: a }))).toBe("bau");
    expect(mark(task({ taskId: "task_1", status: "running", lastSettled: a }))).toBeNull();
    expect(mark(task({ taskId: "task_1", status: "idle", lastSettled: b }))).toBe("bau");
    // B cancelled by the user leaves A as the last settle, still unread.
    expect(mark(task({ taskId: "task_1", status: "cancelled", lastSettled: a }))).toBe("bau");
    const opened = seenAt([[seenKey({ kind: "task", id: "task_1" }), 25]]);
    expect(
      deriveAttention({ ...EMPTY, tasks: [task({ taskId: "task_1", lastSettled: b })], seen: opened }).items,
    ).toEqual([]);
  });

  it("a widget round marks its document, never its session", () => {
    const tasks = [
      task({ taskId: "task_w", lastSettled: { turnId: "t_w", at: 10, status: "completed" } }),
    ];
    const rounds = [round({ turnId: "t_w" })];
    const attention = deriveAttention({ ...EMPTY, tasks, rounds });
    expect(attention.byTask.has("task_w")).toBe(false);
    expect(attention.byRound.get("t_w")).toBe("bau");
    expect(attention.overall).toBe("bau");
  });

  it("a widget's ask marks its document and its session: the session is blocked on it", () => {
    const attention = deriveAttention({
      ...EMPTY,
      tasks: [task({ taskId: "task_w", status: "running" })],
      rounds: [round({ turnId: "t_w", status: "live", settledAt: undefined })],
      runningTurns: [{ taskId: "task_w", turnId: "t_w" }],
      pendingPermissions: [permission("p1", "task_w")],
    });
    expect(attention.byRound.get("t_w")).toBe("error");
    expect(attention.byTask.get("task_w")).toBe("error");
  });

  it("an error no turn produced is marked from the moment it was entered, not from the last turn", () => {
    // A process that died while idle: the task entered error (updatedAt)
    // after its last settle — an old, seen (or widget) completion.
    const tasks = [
      task({ taskId: "task_died", status: "error", updatedAt: 200, lastSettled: { turnId: "t_old", at: 5, status: "completed" } }),
      task({ taskId: "task_widget_died", status: "error", updatedAt: 200, lastSettled: { turnId: "t_w", at: 5, status: "completed" } }),
    ];
    const attention = deriveAttention({
      ...EMPTY,
      tasks,
      rounds: [round({ turnId: "t_w" })],
      seen: seenAt([[seenKey({ kind: "task", id: "task_died" }), 100]]),
    });
    expect(attention.byTask.get("task_died")).toBe("error");
    expect(attention.byTask.get("task_widget_died")).toBe("error");
    // Whereas a turn's own failure is the settle, and looking clears it.
    const turnFailed = deriveAttention({
      ...EMPTY,
      tasks: [task({ taskId: "task_bad", status: "error", lastSettled: { turnId: "t", at: 5, status: "error" } })],
      seen: seenAt([[seenKey({ kind: "task", id: "task_bad" }), 100]]),
    });
    expect(turnFailed.items).toEqual([]);
  });

  it("a round is seen through its document; a later round on the same document is not", () => {
    const rounds = [
      round({ turnId: "t_old", settledAt: 5 }),
      round({ turnId: "t_new", settledAt: 20, status: "error" }),
    ];
    const attention = deriveAttention({
      ...EMPTY,
      rounds,
      seen: seenAt([[seenKey({ kind: "document", id: "/ws-a/doc.md" }), 10]]),
    });
    expect([...attention.byRound]).toEqual([["t_new", "error"]]);
    expect(attention.overall).toBe("error");
  });

  it("cancelled and still-live rounds, and rounds of closed workspaces, say nothing", () => {
    const rounds = [
      round({ turnId: "t_cancel", status: "cancelled" }),
      round({ turnId: "t_live", status: "live", settledAt: undefined }),
      round({ turnId: "t_closed", workspaceKey: "/ws-closed" }),
    ];
    expect(deriveAttention({ ...EMPTY, rounds }).items).toEqual([]);
  });

  it("a harness that never came up is an error that looking clears, and failing again re-marks", () => {
    // A spawn failure (a harness that is not installed) errors the task with
    // no turn behind it. Opening the half-made session is the look that
    // clears it; a later failure enters error again, later than the look.
    const failed = task({ taskId: "task_spawn", status: "error", updatedAt: 50 });
    const gone = task({ taskId: "task_gone", status: "unavailable", updatedAt: 50 });
    const fresh = deriveAttention({ ...EMPTY, tasks: [failed, gone] });
    expect([...fresh.byTask.values()]).toEqual(["error", "error"]);

    const looked = seenAt([
      [seenKey({ kind: "task", id: "task_spawn" }), 60],
      [seenKey({ kind: "task", id: "task_gone" }), 60],
    ]);
    expect(deriveAttention({ ...EMPTY, tasks: [failed, gone], seen: looked }).items).toEqual([]);
    expect(
      deriveAttention({ ...EMPTY, tasks: [{ ...failed, updatedAt: 70 }], seen: looked }).byTask.get("task_spawn"),
    ).toBe("error");
  });

  it("asks are errors that looking does not clear", () => {
    const tasks = [
      task({ taskId: "task_perm", status: "running" }),
      task({ taskId: "task_auth", authRequired: true }),
    ];
    const attention = deriveAttention({
      ...EMPTY,
      tasks,
      runningTurns: [{ taskId: "task_perm", turnId: "t_asking" }],
      pendingPermissions: [permission("p2", "task_perm", 4), permission("p1", "task_perm", 3)],
      seen: seenAt(tasks.map((t) => [seenKey({ kind: "task", id: t.taskId }), 1_000])),
    });
    expect([...attention.byTask.values()]).toEqual(["error", "error"]);
    // The oldest request is the one asked, and the ask carries the turn that
    // raised it so a jump lands there.
    expect(attention.items.map((item) => [item.taskId, item.ask, item.turnId])).toEqual([
      ["task_perm", "permission", "t_asking"],
      ["task_auth", "auth", null],
    ]);
    expect(attention.items[0].permission?.id).toBe("p1");
  });

  it("a permission request is news from when it was asked, not from the task's last change", () => {
    const running = task({ taskId: "task_perm", status: "running", updatedAt: 5 });
    const [item] = deriveAttention({
      ...EMPTY,
      tasks: [running],
      pendingPermissions: [permission("p1", "task_perm", 50)],
    }).items;
    expect(item.since).toBe(50);
  });

  it("a widget round that ended on a choice question asks from its document until answered", () => {
    const question = round({
      turnId: "t_q",
      blobId: "w1",
      outcome: {
        response: { kind: "single_choice", markdown: "Pro or Team?", options: ["Pro", "Team"] },
        summary: null,
        error: null,
        touchedFiles: [],
      },
    });
    const attention = deriveAttention({ ...EMPTY, rounds: [question] });
    expect(attention.byRound.get("t_q")).toBe("error");
    expect(attention.items.map((item) => [item.ask, item.question, item.turnId])).toEqual([
      ["question", "Pro or Team?", "t_q"],
    ]);
    // Looked at, it still asks, as a permission request does...
    const looked = seenAt([[seenKey({ kind: "document", id: "/ws-a/doc.md" }), 20]]);
    expect(deriveAttention({ ...EMPTY, rounds: [question], seen: looked }).items).toHaveLength(1);
    // ...until the widget sends the reply, or leaves it (dismissed).
    const reply = round({ turnId: "t_r", blobId: "w1", status: "live", startedAt: 30, settledAt: undefined });
    expect(deriveAttention({ ...EMPTY, rounds: [question, reply] }).items).toEqual([]);
    expect(deriveAttention({ ...EMPTY, rounds: [{ ...question, left: true }] }).items).toEqual([]);
  });

  it("only a widget's newest round speaks: a gone widget's earlier news goes with it", () => {
    const answer = round({ turnId: "t_a", blobId: "w2", startedAt: 5, settledAt: 10 });
    expect(deriveAttention({ ...EMPTY, rounds: [answer] }).items).toHaveLength(1);
    const deleted = round({ turnId: "t_b", blobId: "w2", startedAt: 30, settledAt: 40, left: true });
    expect(deriveAttention({ ...EMPTY, rounds: [answer, deleted] }).items).toEqual([]);
  });

  it("a widget's issue is a failure, cleared by looking", () => {
    const issue = round({
      turnId: "t_i",
      outcome: {
        response: { kind: "issue", title: "Blocked", markdown: "The file is locked." },
        summary: null,
        error: null,
        touchedFiles: [],
      },
    });
    const [item] = deriveAttention({ ...EMPTY, rounds: [issue] }).items;
    expect(attentionReason(item)).toBe("failed");
    const looked = seenAt([[seenKey({ kind: "document", id: "/ws-a/doc.md" }), 20]]);
    expect(deriveAttention({ ...EMPTY, rounds: [issue], seen: looked }).items).toEqual([]);
  });

  it("a restored session keeps a response the user never saw", () => {
    // A restart or a closed workspace puts the session to sleep; what it
    // answered before that is still unread until its chat is looked at.
    const restored = task({
      taskId: "task_restored",
      status: "restored",
      lastSettled: { turnId: "t1", at: 10, status: "completed" },
    });
    expect(deriveAttention({ ...EMPTY, tasks: [restored] }).byTask.get("task_restored")).toBe("bau");
    const looked = seenAt([[seenKey({ kind: "task", id: "task_restored" }), 10]]);
    expect(deriveAttention({ ...EMPTY, tasks: [restored], seen: looked }).items).toEqual([]);
  });

  it("what settled before the seen ledger started is history, a widget's question too", () => {
    // An earlier version let a relaunch clear a result without a recorded
    // look: from before the ledger started, none of it needs the user.
    const since = seenAt([["since", 50]]);
    const old = task({
      taskId: "task_old",
      status: "restored",
      lastSettled: { turnId: "t_old", at: 40, status: "completed" },
    });
    const question = round({
      turnId: "t_q",
      blobId: "w9",
      settledAt: 40,
      outcome: {
        response: { kind: "single_choice", markdown: "Pro or Team?", options: ["Pro", "Team"] },
        summary: null,
        error: null,
        touchedFiles: [],
      },
    });
    expect(deriveAttention({ ...EMPTY, tasks: [old], rounds: [question], seen: since }).items).toEqual([]);
    // After it, a result never seen survives a relaunch, as before.
    const newer = { ...old, lastSettled: { turnId: "t_new", at: 60, status: "completed" as const } };
    const later = { ...question, settledAt: 60 };
    expect(
      deriveAttention({ ...EMPTY, tasks: [newer], rounds: [later], seen: since }).items.map((item) => item.turnId),
    ).toEqual(["t_q", "t_new"]);
  });

  it("lists every unseen response, asks first and then newest", () => {
    const tasks = [
      task({ taskId: "task_done", lastSettled: { turnId: "t1", at: 30, status: "completed" } }),
      task({ taskId: "task_failed", lastSettled: { turnId: "t2", at: 20, status: "error" } }),
      task({ taskId: "task_auth", authRequired: true, updatedAt: 5 }),
    ];
    const rounds = [round({ turnId: "t_r", settledAt: 40 })];
    expect(
      deriveAttention({ ...EMPTY, tasks, rounds }).items.map((item) => [item.taskId, item.kind]),
    ).toEqual([
      ["task_auth", "error"],
      [rounds[0].taskId, "bau"],
      ["task_done", "bau"],
      ["task_failed", "error"],
    ]);
  });

  it("the sidebar's one dot is terracotta when anything is an error, else sage", () => {
    expect(mostPressing(null, null)).toBeNull();
    expect(mostPressing("bau", null)).toBe("bau");
    expect(mostPressing("bau", "error")).toBe("error");
    const attention = deriveAttention({
      ...EMPTY,
      tasks: [task({ taskId: "task_done", lastSettled: { turnId: "t1", at: 10, status: "completed" } })],
      rounds: [round({ turnId: "t_bad", status: "error" })],
    });
    expect(attention.byTask.get("task_done")).toBe("bau");
    expect(attention.byRound.get("t_bad")).toBe("error");
    expect(attention.overall).toBe("error");
  });

  it("orders across workspaces newest first", () => {
    const attention = deriveAttention({
      ...EMPTY,
      openWorkspaceKeys: new Set(["/ws-a", "/ws-b"]),
      tasks: [
        task({ taskId: "task_a", workspacePath: "/ws-a", status: "unavailable", updatedAt: 3 }),
        // (unavailable since 3, never looked at: counts)
        task({ taskId: "task_b", workspacePath: "/ws-b/", lastSettled: { turnId: "t", at: 9, status: "completed" } }),
      ],
      rounds: [round({ turnId: "t_b", workspaceKey: "/ws-b", status: "error", settledAt: 7 })],
    });
    expect(attention.items.map((item) => item.since)).toEqual([9, 7, 3]);
  });

  it("says why each item is here", () => {
    const tasks = [
      task({ taskId: "task_perm" }),
      task({ taskId: "task_auth", authRequired: true }),
      task({ taskId: "task_failed", lastSettled: { turnId: "t1", at: 10, status: "error" } }),
      task({ taskId: "task_done", lastSettled: { turnId: "t2", at: 10, status: "completed" } }),
      task({ taskId: "task_gone", status: "unavailable", updatedAt: 5 }),
    ];
    const reasons = new Map(
      deriveAttention({ ...EMPTY, tasks, pendingPermissions: [permission("p1", "task_perm")] })
        .items.map((item) => [item.taskId, attentionReason(item)]),
    );
    expect(Object.fromEntries(reasons)).toEqual({
      task_perm: "approval",
      task_auth: "sign-in",
      task_failed: "failed",
      task_done: "finished",
      task_gone: "unavailable",
    });
  });

  it("a session's row stands for every chat turn that settled since the last look", () => {
    const done = task({ taskId: "task_done", lastSettled: { turnId: "t3", at: 30, status: "completed" } });
    // t2 was running when the user looked (at 10) and finished after: its
    // result is as unread as t3's.
    const settledTurns = [
      { taskId: "task_done", turnId: "t1", settledAt: 5 },
      { taskId: "task_done", turnId: "t2", settledAt: 20 },
      { taskId: "task_done", turnId: "t3", settledAt: 30 },
    ];
    const looked = seenAt([[seenKey({ kind: "task", id: "task_done" }), 10]]);
    const [item] = deriveAttention({ ...EMPTY, tasks: [done], settledTurns, seen: looked }).items;
    expect(item.turns).toBe(2);
    // One turn is just the row; no count.
    const [single] = deriveAttention({
      ...EMPTY,
      tasks: [done],
      settledTurns: settledTurns.slice(2),
      seen: looked,
    }).items;
    expect(single.turns).toBeUndefined();
  });
});
