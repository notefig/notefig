/**
 * Attention — the notifications about agent work (modules/notifications:
 * a session's `agent:permission` and `agent:session`, a widget's
 * `prompt-round`), read as what Everything, the status menu and the
 * session rows point the user at. The kinds decide what needs the user and
 * when it stops; this only joins each with the rows it names and sorts.
 *
 * Two kinds, in two colours:
 *  - **bau** — a turn finished; the blue dot. Clears when looked at.
 *  - **error** — the amber the prompt widget uses for issues: a failure, or
 *    an ask (a permission, a sign-in, a question back).
 */
import type { AgentPermissionRequestRow, AgentTaskRow } from "@notefig/shared/agent";
import type { NotificationRow } from "@/modules/notifications";
import type { SeenTarget } from "@/modules/seen";

export type AttentionKind = "bau" | "error";
/** A question the agent is blocked on; answered where the item jumps to. */
export type AttentionAsk = "permission" | "auth" | "question";

export interface AttentionItem {
  /** The notification's id. */
  id: string;
  target: SeenTarget;
  kind: AttentionKind;
  taskId: string;
  turnId: string | null;
  since: number;
  workspaceKey: string;
  ask?: AttentionAsk;
  /** The pending request it asks about (ask "permission"). */
  permission?: AgentPermissionRequestRow;
  /** The task row, for what an ask says about itself. */
  task?: AgentTaskRow;
  /** The question a widget round asks (ask "question"). */
  question?: string;
  /** How many documents a widget round changed. */
  touchedFiles?: number;
  /** A widget round's prompt, first line. */
  prompt?: string;
  /** Its document (target "document") is a scratchpad. */
  isScratchpad?: true;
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

/** error outranks bau. */
export function mostPressing(
  a: AttentionKind | null,
  b: AttentionKind | null,
): AttentionKind | null {
  if (a === "error" || b === "error") return "error";
  return a ?? b;
}

/** A notification about agent work as an item; null for another kind's, or
 *  a request that has just been answered. */
function itemOf(
  row: NotificationRow,
  tasks: ReadonlyMap<string, AgentTaskRow>,
  permissions: ReadonlyMap<string, AgentPermissionRequestRow>,
): AttentionItem | null {
  const base = {
    id: row.id,
    kind: row.urgency === "news" ? ("bau" as const) : ("error" as const),
    since: row.at,
  };
  switch (row.kind) {
    case "agent:permission": {
      const { requestId, documentPath, ...detail } = row.detail;
      const permission = permissions.get(requestId);
      if (!permission) return null;
      const task = tasks.get(detail.taskId);
      // Asked in a widget's round: about its document, where it's answered.
      const target = documentPath
        ? { kind: "document" as const, id: documentPath }
        : { kind: "task" as const, id: detail.taskId };
      return { ...base, ...detail, target, ask: "permission", permission, task };
    }
    case "agent:session": {
      const { signIn, ...detail } = row.detail;
      const target = { kind: "task" as const, id: detail.taskId };
      const ask = signIn ? { ask: "auth" as const } : {};
      return { ...base, ...detail, ...ask, target, task: tasks.get(detail.taskId) };
    }
    case "prompt-round": {
      const { documentPath, ...detail } = row.detail;
      const target = { kind: "document" as const, id: documentPath };
      const ask = detail.question ? { ask: "question" as const } : {};
      return { ...base, ...detail, ...ask, target };
    }
  }
}

/** The notifications about agent work, joined and sorted — pure, for tests. */
export function attentionOf(rows: {
  notifications: readonly NotificationRow[];
  tasks: ReadonlyMap<string, AgentTaskRow>;
  permissions: ReadonlyMap<string, AgentPermissionRequestRow>;
}): Attention {
  const items = rows.notifications
    .flatMap((row) => itemOf(row, rows.tasks, rows.permissions) ?? [])
    .sort(
      (a, b) =>
        Number(b.ask !== undefined) - Number(a.ask !== undefined) ||
        b.since - a.since,
    );
  const byTask = new Map<string, AttentionKind>();
  const byRound = new Map<string, AttentionKind>();
  let overall: AttentionKind | null = null;
  for (const item of items) {
    // A widget's ask blocks its session too: the session shows it.
    if (item.target.kind === "task" || item.ask) {
      byTask.set(item.taskId, mostPressing(byTask.get(item.taskId) ?? null, item.kind)!);
    }
    if (item.target.kind !== "task" && item.turnId) byRound.set(item.turnId, item.kind);
    overall = mostPressing(overall, item.kind);
  }
  return { items, byTask, byRound, overall };
}
