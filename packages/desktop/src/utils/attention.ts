/**
 * Attention — what the app should point the user at, derived.
 *
 * Nothing announces "needs attention". Every participating entity keeps
 * the durable fact it already owns — a task row's `lastSettled`, a prompt
 * round's `settledAt`, a pending permission, the auth flag — and this
 * module joins those against `seen` (when the user last looked at where
 * the thing lives). A new participant adds a row field and a case here;
 * it never registers, emits, or stores a mark of its own.
 *
 * Everything that responded and has not been seen needs attention — a
 * finished turn, a failure, a question — and all of it is listed together
 * (the Everything view's "Needs attention"), asks first.
 *
 * Two kinds, in two colours:
 *  - **bau** — a turn finished; the blue dot. Clears when looked at.
 *  - **error** — the amber the prompt widget uses for issues. A failed
 *    turn, a harness that never came up, a session that has gone: each
 *    clears when looked at, and a later failure marks it again. Only a
 *    session that is *asking* (permission, sign-in) clears when answered.
 *    A widget round that ended on a question asks too, from its document,
 *    and clears as a round does — looked at, which answering it is.
 *
 * A widget round lands on its document, never on its session: the widget
 * is where the user is pointed, so the session stays quiet.
 */
import type {
  AgentPermissionRequestRow,
  AgentTaskRow,
  AgentTurn,
} from "@/modules/agents/react";
import type { PromptRoundRow } from "@/modules/prompt-rounds";
import { lastSeenAt, type SeenTarget } from "@/modules/seen";
import { workspaceKey } from "@/utils/path";
import { previewLine } from "@/utils/format";
import { awaitsReply } from "@notefig/shared/agent";

export type AttentionKind = "bau" | "error";
/** A question the agent is blocked on; answered where the item jumps to. */
export type AttentionAsk = "permission" | "auth" | "question";

export interface AttentionItem {
  target: SeenTarget;
  kind: AttentionKind;
  taskId: string;
  turnId: string | null;
  since: number;
  workspaceKey: string;
  ask?: AttentionAsk;
  /** The head of the task's pending permission queue (ask "permission"). */
  permission?: AgentPermissionRequestRow;
  /** The task row, for what an ask says about itself. */
  task?: AgentTaskRow;
  /** The question a widget round asks (ask "question"). */
  question?: string;
  /** How many documents a widget round changed. */
  touchedFiles?: number;
  /** A widget round's prompt, first line — what its row is called. */
  prompt?: string;
  /** What a widget round came back with, first line: its error, its answer
   *  or its summary. Absent on a question (the question is the label). */
  preview?: string;
  /** A session's turns that settled since it was last looked at, when
   *  there is more than one: the row stands for all of them. */
  turns?: number;
}

/** Why an item needs the user, in a word — what its row says first. */
export type AttentionReason =
  "approval" | "sign-in" | "question" | "failed" | "unavailable" | "finished";

export function attentionReason(item: AttentionItem): AttentionReason {
  if (item.ask === "permission") return "approval";
  if (item.ask === "auth") return "sign-in";
  if (item.ask === "question") return "question";
  if (item.task?.status === "unavailable") return "unavailable";
  return item.kind === "error" ? "failed" : "finished";
}

export interface Attention {
  /** Asks first (the agent is blocked on them), then newest first. */
  items: AttentionItem[];
  byTask: ReadonlyMap<string, AttentionKind>;
  byRound: ReadonlyMap<string, AttentionKind>;
  /** The most pressing kind over everything — the one dot, on the rail's
   *  Everything button (where the list is). */
  overall: AttentionKind | null;
}

function isWorking(task: AgentTaskRow): boolean {
  return task.status === "running" || task.status === "starting";
}

/** error outranks bau. */
export function mostPressing(
  a: AttentionKind | null,
  b: AttentionKind | null,
): AttentionKind | null {
  if (a === "error" || b === "error") return "error";
  return a ?? b;
}

/** Pending permission requests per task, oldest first (ids sort chronological). */
function headPermissionByTask(
  pending: AgentPermissionRequestRow[],
): Map<string, AgentPermissionRequestRow> {
  const heads = new Map<string, AgentPermissionRequestRow>();
  const sorted = pending
    .filter((request) => request.status === "pending")
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const request of sorted) {
    if (!heads.has(request.taskId)) heads.set(request.taskId, request);
  }
  return heads;
}

/** What a task is blocked on, if anything: answered where the item jumps to. */
function askOf(
  task: AgentTaskRow,
  permission: AgentPermissionRequestRow | undefined,
): (Pick<AttentionItem, "ask" | "permission"> & Partial<Pick<AttentionItem, "since">>) | null {
  // A request is news from when it was made, not from the row's last change.
  if (permission) {
    return { ask: "permission", permission, since: permission.requestedAt };
  }
  if (task.authRequired) return { ask: "auth" };
  return null;
}

/**
 * An error or absence no turn produced — a harness that never came up, a
 * load failure, a process that died while idle. A turn's own failure is
 * the settle instead: its status is "error" too.
 */
function isErrorNoTurnProduced(task: AgentTaskRow): boolean {
  return (
    task.status === "unavailable" ||
    (task.status === "error" && task.lastSettled?.status !== "error")
  );
}

/** The last settle, when it is news for this session. */
function settledTurnAttention(
  task: AgentTaskRow,
  settled: NonNullable<AgentTaskRow["lastSettled"]>,
  isWidgetRound: (turnId: string) => boolean,
  lastLooked: number,
): Pick<AttentionItem, "kind" | "turnId" | "since"> | null {
  // A widget round's result is in its document; the session stays quiet.
  if (isWidgetRound(settled.turnId)) return null;
  if (settled.at <= lastLooked) return null;
  // A finished turn on a session that has since started another is not
  // news: the session has moved on, and the new turn re-marks it when it
  // settles. (A failure still stands — it is what the new turn follows.)
  if (settled.status === "completed" && isWorking(task)) return null;
  return {
    kind: settled.status === "error" ? "error" : "bau",
    turnId: settled.turnId,
    since: settled.at,
  };
}

function taskAttention(
  task: AgentTaskRow,
  permission: AgentPermissionRequestRow | undefined,
  runningTurnId: string | null,
  isWidgetRound: (turnId: string) => boolean,
  seen: ReadonlyMap<string, number>,
  settledTurns: readonly Pick<AgentTurn, "turnId" | "settledAt">[],
): AttentionItem | null {
  const target: SeenTarget = { kind: "task", id: task.taskId };
  const base = {
    target,
    taskId: task.taskId,
    // The turn in flight when the item was raised — what a jump prefers
    // when the task has several widgets bound to it.
    turnId: runningTurnId,
    since: task.updatedAt,
    workspaceKey: workspaceKey(task.workspacePath),
    task,
  };
  // Asks clear when answered, not when looked at: the run is blocked on it.
  const ask = askOf(task, permission);
  if (ask) return { ...base, kind: "error", ...ask };

  const lastLooked = lastSeenAt(seen, target);
  // Its moment is the row's last transition (`updatedAt`, bumped on the way
  // into the status), and the comparison is the same as a turn's: newer
  // than the last look it is marked; looked at, it clears; failing again
  // re-marks it.
  if (isErrorNoTurnProduced(task)) {
    return task.updatedAt > lastLooked ? { ...base, kind: "error" } : null;
  }
  if (!task.lastSettled) return null;
  const settled = settledTurnAttention(
    task,
    task.lastSettled,
    isWidgetRound,
    lastLooked,
  );
  if (!settled) return null;
  // Every chat turn that settled since the last look is in this one row.
  const turns = settledTurns.filter(
    (turn) =>
      (turn.settledAt ?? 0) > lastLooked && !isWidgetRound(turn.turnId),
  ).length;
  return { ...base, ...settled, ...(turns > 1 ? { turns } : {}) };
}

/** The first line of what a round came back with: its error, else its
 *  answer, else its summary. */
function roundPreview(outcome: NonNullable<PromptRoundRow["outcome"]>): string {
  return previewLine(outcome.error ?? outcome.response?.markdown ?? outcome.summary ?? "");
}

/** What a settled round left for its row: the question it asks, or the
 *  first line of what came back; and how many documents it changed. */
function roundFindings(
  round: PromptRoundRow,
): Pick<AttentionItem, "ask" | "question" | "preview" | "touchedFiles"> {
  const outcome = round.outcome;
  if (!outcome) return {};
  const touched = outcome.touchedFiles.length;
  const files = touched > 0 ? { touchedFiles: touched } : {};
  const response = outcome.response;
  if (round.status === "completed" && response && awaitsReply(response)) {
    return { ask: "question", question: response.markdown, ...files };
  }
  const preview = roundPreview(outcome);
  return preview ? { preview, ...files } : files;
}

function roundAttention(
  round: PromptRoundRow,
  seen: ReadonlyMap<string, number>,
): AttentionItem | null {
  const settled = round.status === "completed" || round.status === "error";
  if (!settled || round.settledAt === undefined) return null;
  const target: SeenTarget = { kind: "document", id: round.documentPath };
  if (round.settledAt <= lastSeenAt(seen, target)) return null;
  const findings = roundFindings(round);
  return {
    target,
    kind: round.status === "error" || findings.ask ? "error" : "bau",
    taskId: round.taskId,
    turnId: round.turnId,
    prompt: round.prompt,
    ...findings,
    since: round.settledAt,
    workspaceKey: round.workspaceKey,
  };
}

/** The attention model as a pure function of the rows — exported for tests. */
export function deriveAttention(rows: {
  tasks: AgentTaskRow[];
  rounds: PromptRoundRow[];
  runningTurns: Pick<AgentTurn, "taskId" | "turnId">[];
  /** Turns that completed or failed, for how many a row stands for. Turn
   *  rows live in memory only, so a relaunch counts from none. */
  settledTurns?: Pick<AgentTurn, "taskId" | "turnId" | "settledAt">[];
  openWorkspaceKeys: ReadonlySet<string>;
  pendingPermissions: AgentPermissionRequestRow[];
  seen: ReadonlyMap<string, number>;
}): Attention {
  const heads = headPermissionByTask(rows.pendingPermissions);
  const runningByTask = new Map(
    rows.runningTurns.map((t) => [t.taskId, t.turnId]),
  );
  const settledByTask = new Map<
    string,
    Pick<AgentTurn, "turnId" | "settledAt">[]
  >();
  for (const turn of rows.settledTurns ?? []) {
    settledByTask.set(turn.taskId, [
      ...(settledByTask.get(turn.taskId) ?? []),
      turn,
    ]);
  }
  const roundTurnIds = new Set(rows.rounds.map((round) => round.turnId));
  const isWidgetRound = (turnId: string) => roundTurnIds.has(turnId);

  const items: AttentionItem[] = [];
  const byTask = new Map<string, AttentionKind>();
  const byRound = new Map<string, AttentionKind>();
  let overall: AttentionKind | null = null;

  for (const task of rows.tasks) {
    const item = taskAttention(
      task,
      heads.get(task.taskId),
      runningByTask.get(task.taskId) ?? null,
      isWidgetRound,
      rows.seen,
      settledByTask.get(task.taskId) ?? [],
    );
    if (!item) continue;
    items.push(item);
    byTask.set(task.taskId, item.kind);
  }
  for (const round of rows.rounds) {
    if (!rows.openWorkspaceKeys.has(round.workspaceKey)) continue;
    const item = roundAttention(round, rows.seen);
    if (!item) continue;
    items.push(item);
    byRound.set(round.turnId, item.kind);
  }
  for (const item of items) overall = mostPressing(overall, item.kind);
  items.sort(
    (a, b) =>
      Number(b.ask !== undefined) - Number(a.ask !== undefined) ||
      b.since - a.since,
  );

  return {
    items,
    byTask,
    byRound,
    overall,
  };
}
