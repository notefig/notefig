/**
 * What a prompt widget's rounds have to tell the user, as a notification
 * kind (modules/notifications): `prompt-round`, a round that settled since
 * its document was last in front — its answer, or its failure (a failed
 * turn, or the agent reporting an issue it couldn't get past). Looking at
 * the document clears it. A question it asks back is an ask, as a
 * permission request is: it stands, looked at or not, until the widget
 * sends its next round (the reply) or leaves it (dismissed, edited,
 * deleted). Only a widget's newest round speaks: the sidebar has a line
 * per widget, not per turn. Only rounds in open workspaces: a closed
 * one's widgets are nowhere to be seen.
 */
import { defineModule } from "@notefig/core";
import { awaitsReply } from "@notefig/shared/agent";
import {
  notificationsModule,
  type NotificationDetails,
  type NotificationDraft,
} from "@/modules/notifications";
import { isScratchpadPath } from "@/modules/scratchpads";
import { lastSeenAt, seenModule, seenSince } from "@/modules/seen";
import { workspacesModule } from "@/modules/workspaces";
import { getFileName } from "@/utils/fs";
import { previewLine } from "@/utils/format";
import { newestPerWidget, promptRoundsModule, type PromptRoundRow } from "./prompt-rounds";

declare module "@/modules/notifications" {
  interface NotificationDetails {
    "prompt-round": {
      taskId: string;
      turnId: string;
      documentPath: string;
      /** The document is a scratchpad. */
      isScratchpad?: true;
      workspaceKey: string;
      /** The prompt, first line. */
      prompt: string;
      /** The question it asks back. */
      question?: string;
      /** What came back, first line: its error, answer or summary. */
      preview?: string;
      /** How many documents it changed. */
      touchedFiles?: number;
    };
  }
}

/** What a settled round left: the question it asks, else the first line
 *  of what came back; and how many documents it changed. */
function findings(
  round: PromptRoundRow,
): Pick<NotificationDetails["prompt-round"], "question" | "preview" | "touchedFiles"> {
  const outcome = round.outcome;
  if (!outcome) return {};
  const touched = outcome.touchedFiles.length;
  const files = touched > 0 ? { touchedFiles: touched } : {};
  const response = outcome.response;
  if (round.status === "completed" && response && awaitsReply(response)) {
    return { question: response.markdown, ...files };
  }
  const preview = previewLine(
    outcome.error ?? response?.markdown ?? outcome.summary ?? "",
  );
  return preview ? { preview, ...files } : files;
}

export function roundNotifications(rows: {
  rounds: PromptRoundRow[];
  openWorkspaceKeys: ReadonlySet<string>;
  seen: ReadonlyMap<string, number>;
}): NotificationDraft<"prompt-round">[] {
  // A widget that moved on (sent again: a reply, an edit) or is gone: what
  // its earlier rounds said has no line left to show on.
  const speaking = newestPerWidget(rows.rounds).filter((round) => !round.left);
  return speaking.flatMap((round) => {
    const settled = round.status === "completed" || round.status === "error";
    if (!settled || round.settledAt === undefined) return [];
    if (!rows.openWorkspaceKeys.has(round.workspaceKey)) return [];
    const found = findings(round);
    // A question asks until answered, looked at or not; one from before the
    // ledger started is history like any other result.
    const seenAt = found.question
      ? seenSince(rows.seen)
      : lastSeenAt(rows.seen, { kind: "document", id: round.documentPath });
    if (round.settledAt <= seenAt) return [];
    const failed = round.status === "error" || round.outcome?.response?.kind === "issue";
    return [
      {
        key: round.turnId,
        at: round.settledAt,
        urgency: found.question ? "ask" : failed ? "error" : "news",
        place: round.documentPath,
        detail: {
          taskId: round.taskId,
          turnId: round.turnId,
          documentPath: round.documentPath,
          ...(isScratchpadPath(round.workspacePath, round.documentPath)
            ? { isScratchpad: true as const }
            : {}),
          workspaceKey: round.workspaceKey,
          prompt: round.prompt,
          ...found,
        },
      },
    ];
  });
}

export const roundNotificationsModule = defineModule({
  name: "roundNotifications",
  needs: [notificationsModule, promptRoundsModule, seenModule, workspacesModule],
  boot: (_api, ctx) => {
    const rounds = ctx.use("promptRounds").collection;
    const seen = ctx.use("seen").collection;
    const open = ctx.use("workspaceRegistry").collection;
    return ctx.use("notifications").register({
      id: "prompt-round",
      watch: [rounds, seen, open],
      ready: () => Promise.all([rounds.preload(), ctx.use("seen").ready(), open.preload()]),
      current: () =>
        roundNotifications({
          rounds: rounds.toArray,
          openWorkspaceKeys: new Set(open.toArray.map((row) => row.key)),
          seen: new Map(seen.toArray.map((row) => [row.id, row.lastSeenAt])),
        }),
      describe: ({ detail }) => ({
        title: getFileName(detail.documentPath),
        body: detail.question ?? detail.preview ?? detail.prompt,
      }),
    });
  },
});
