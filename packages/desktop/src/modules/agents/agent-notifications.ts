/**
 * What sessions have to tell the user, as notification kinds
 * (modules/notifications):
 *
 * - `agent:permission` — the harness asks before a tool. Leaves when
 *   answered, not when looked at: the run is blocked on it. One per
 *   session at a time, its oldest; the next arrives when that is answered.
 * - `agent:session` — a sign-in it needs (an ask too), a failure no turn
 *   produced (a harness that never came up, a session gone), or turns that
 *   settled since the user last looked at its chat. Seeing the chat clears
 *   all but the sign-in; a later failure or turn brings it back.
 *
 * A widget's turn is news on its document (prompt-widgets'
 * `prompt-round`), so the session stays quiet about it.
 */
import type {
  AgentPermissionRequestRow,
  AgentTaskRow,
  AgentTurn,
} from "@notefig/shared/agent";
import { defineModule } from "@notefig/core";
import {
  notificationsModule,
  type NotificationDraft,
} from "@/modules/notifications";
import { promptRoundsModule, type PromptRoundRow } from "@/modules/prompt-rounds";
import { isScratchpadPath } from "@/modules/scratchpads";
import { lastSeenAt, seenModule } from "@/modules/seen";
import { agentTabId } from "@/modules/tabs";
import { getFileName } from "@/utils/fs";
import { workspaceKey } from "@/utils/path";
import i18n from "@/utils/intl";
import { agentStoreModule } from "./agent-collections";

declare module "@/modules/notifications" {
  interface NotificationDetails {
    "agent:permission": {
      taskId: string;
      /** The turn it asks in: a widget's round shows it on its line. */
      turnId: string | null;
      requestId: string;
      workspaceKey: string;
      /** Asked in a widget's round: its document, whether that is a
       *  scratchpad, and the round's prompt — where the ask is answered. */
      documentPath?: string;
      isScratchpad?: true;
      prompt?: string;
    };
    "agent:session": {
      taskId: string;
      /** The turn it is about: the one settled, else the one running. */
      turnId: string | null;
      workspaceKey: string;
      /** Blocked on a sign-in. */
      signIn?: true;
      /** How many turns settled since the chat was last looked at, past one. */
      turns?: number;
    };
  }
}

function isWorking(task: AgentTaskRow): boolean {
  return task.status === "running" || task.status === "starting";
}

/** An error or absence no turn produced — a harness that never came up, a
 *  load failure, a process that died while idle. A turn's own failure is
 *  its settle instead: its status is "error" too. */
function isErrorNoTurnProduced(task: AgentTaskRow): boolean {
  return (
    task.status === "unavailable" ||
    (task.status === "error" && task.lastSettled?.status !== "error")
  );
}

/** Each session's oldest pending request. */
export function permissionNotifications(rows: {
  requests: AgentPermissionRequestRow[];
  tasks: ReadonlyMap<string, AgentTaskRow>;
  runningTurnOf: (taskId: string) => string | null;
  /** A widget's turn's round: where it shows. */
  roundOf: (turnId: string) => PromptRoundRow | undefined;
}): NotificationDraft<"agent:permission">[] {
  const heads = new Map<string, AgentPermissionRequestRow>();
  for (const request of [...rows.requests].sort((a, b) => a.requestedAt - b.requestedAt)) {
    if (request.status === "pending" && !heads.has(request.taskId)) {
      heads.set(request.taskId, request);
    }
  }
  return [...heads.values()].flatMap((request) => {
    const task = rows.tasks.get(request.taskId);
    if (!task) return [];
    const turnId = rows.runningTurnOf(request.taskId);
    const round = turnId ? rows.roundOf(turnId) : undefined;
    return [
      {
        key: request.id,
        at: request.requestedAt,
        urgency: "ask" as const,
        // Asked in a widget's turn, it is answered on the widget.
        place: round?.documentPath ?? agentTabId(request.taskId),
        detail: {
          taskId: request.taskId,
          turnId,
          requestId: request.id,
          workspaceKey: workspaceKey(task.workspacePath),
          ...(round && {
            documentPath: round.documentPath,
            prompt: round.prompt,
            ...(isScratchpadPath(round.workspacePath, round.documentPath)
              ? { isScratchpad: true as const }
              : {}),
          }),
        },
      },
    ];
  });
}

/** The session's last chat turn to settle: its row's, unless that was a
 *  widget's (news on its document), then the newest chat turn in memory —
 *  a widget settling after it doesn't silence it. */
function lastChatSettle(
  task: AgentTaskRow,
  turns: readonly AgentTurn[],
  isWidgetTurn: (turnId: string) => boolean,
): AgentTaskRow["lastSettled"] {
  const last = task.lastSettled;
  if (last && !isWidgetTurn(last.turnId)) return last;
  let newest: AgentTaskRow["lastSettled"];
  for (const turn of turns) {
    const settledAt = turn.settledAt ?? 0;
    if (turn.status !== "completed" && turn.status !== "error") continue;
    if (isWidgetTurn(turn.turnId) || settledAt <= (newest?.at ?? 0)) continue;
    newest = { turnId: turn.turnId, at: settledAt, status: turn.status };
  }
  return newest;
}

function sessionNotification(
  task: AgentTaskRow,
  turns: readonly AgentTurn[],
  isWidgetTurn: (turnId: string) => boolean,
  lastLooked: number,
): NotificationDraft<"agent:session"> | null {
  const running = turns.find((turn) => turn.status === "running")?.turnId ?? null;
  const detail = {
    taskId: task.taskId,
    turnId: running,
    workspaceKey: workspaceKey(task.workspacePath),
  };
  const draft = { key: task.taskId, at: task.updatedAt, place: agentTabId(task.taskId), detail };
  if (task.authRequired) {
    return { ...draft, urgency: "ask", detail: { ...detail, signIn: true } };
  }
  // A failure's moment is the row's last transition, compared as a turn's
  // is: newer than the last look it shows; looked at, it clears; failing
  // again brings it back.
  if (isErrorNoTurnProduced(task)) {
    return task.updatedAt > lastLooked ? { ...draft, urgency: "error" } : null;
  }
  const settled = lastChatSettle(task, turns, isWidgetTurn);
  if (!settled || settled.at <= lastLooked) return null;
  // A finished turn on a session that has since started another is not
  // news: the new turn brings it back when it settles. (A failure still
  // stands — it is what the new turn follows.)
  if (settled.status === "completed" && isWorking(task)) return null;
  // Every chat turn that settled since the last look is this one row.
  const count = turns.filter(
    (turn) =>
      (turn.status === "completed" || turn.status === "error") &&
      (turn.settledAt ?? 0) > lastLooked &&
      !isWidgetTurn(turn.turnId),
  ).length;
  return {
    ...draft,
    at: settled.at,
    urgency: settled.status === "error" ? "error" : "news",
    detail: { ...detail, turnId: settled.turnId, ...(count > 1 ? { turns: count } : {}) },
  };
}

export function sessionNotifications(rows: {
  tasks: AgentTaskRow[];
  /** Turn rows live in memory only: after a relaunch, none have settled. */
  turns: AgentTurn[];
  isWidgetTurn: (turnId: string) => boolean;
  seen: ReadonlyMap<string, number>;
}): NotificationDraft<"agent:session">[] {
  const turnsByTask = new Map<string, AgentTurn[]>();
  for (const turn of rows.turns) {
    const list = turnsByTask.get(turn.taskId);
    if (list) list.push(turn);
    else turnsByTask.set(turn.taskId, [turn]);
  }
  return rows.tasks.flatMap((task) => {
    const draft = sessionNotification(
      task,
      turnsByTask.get(task.taskId) ?? [],
      rows.isWidgetTurn,
      lastSeenAt(rows.seen, { kind: "task", id: task.taskId }),
    );
    return draft ? [draft] : [];
  });
}

const titleOf = (task: AgentTaskRow | undefined) =>
  task?.title.trim() || i18n.t("attentionUntitled");

export const agentNotificationsModule = defineModule({
  name: "agentNotifications",
  needs: [notificationsModule, agentStoreModule, promptRoundsModule, seenModule],
  boot: (_api, ctx) => {
    const { register } = ctx.use("notifications");
    const store = ctx.use("agentStore");
    const rounds = ctx.use("promptRounds").collection;
    const seen = ctx.use("seen").collection;
    const ready = () => Promise.all([store.tasks.preload(), rounds.preload(), ctx.use("seen").ready()]);
    const runningTurnOf = (taskId: string) =>
      store.turns.toArray.find((turn) => turn.taskId === taskId && turn.status === "running")
        ?.turnId ?? null;
    const stopPermissions = register({
      id: "agent:permission",
      // Rounds too: a widget's ask names its document, which can move.
      watch: [store.permissionRequests, store.turns, rounds],
      ready,
      current: () =>
        permissionNotifications({
          requests: store.permissionRequests.toArray,
          tasks: new Map(store.tasks.toArray.map((task) => [task.taskId, task])),
          runningTurnOf,
          roundOf: (turnId) => rounds.get(turnId),
        }),
      describe: ({ detail }) => ({
        title: i18n.t("attentionPermission", {
          // A widget's names its document; a session's, the session.
          title: detail.documentPath
            ? getFileName(detail.documentPath)
            : titleOf(store.tasks.get(detail.taskId)),
        }),
        body: store.permissionRequests.get(detail.requestId)?.title,
      }),
    });
    const stopSessions = register({
      id: "agent:session",
      watch: [store.tasks, store.turns, rounds, seen],
      ready,
      current: () =>
        sessionNotifications({
          tasks: store.tasks.toArray,
          turns: store.turns.toArray,
          isWidgetTurn: (turnId) => rounds.has(turnId),
          seen: new Map(seen.toArray.map((row) => [row.id, row.lastSeenAt])),
        }),
      describe: ({ urgency, detail }) => {
        const title = titleOf(store.tasks.get(detail.taskId));
        if (detail.signIn) return { title: i18n.t("attentionAuth", { title }) };
        return {
          title,
          body: i18n.t(urgency === "error" ? "attentionFailed" : "attentionFinished"),
        };
      },
    });
    return () => {
      stopPermissions();
      stopSessions();
    };
  },
});
