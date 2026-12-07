/**
 * What a prompt widget's rounds have to tell the user, as a notification
 * kind (modules/notifications): `prompt-round`, a round that settled since
 * its document was last in front — its answer, or its failure (a failed
 * turn, or the agent reporting an issue it couldn't get past). Looking at
 * the document clears it. A question it asks back is an ask, as a
 * permission request is: it stands, looked at or not, until the widget
 * sends its next round (the reply) or leaves it (dismissed, edited). Only rounds in open workspaces: a
 * closed one's widgets are nowhere to be seen.
 */
import { defineModule } from "@notefig/core";
import { awaitsReply } from "@notefig/shared/agent";
import {
  notificationsModule,
  type NotificationDetails,
  type NotificationDraft,
} from "@/modules/notifications";
import { isScratchpadPath } from "@/modules/scratchpads";
import { lastSeenAt, seenModule } from "@/modules/seen";
import { workspacesModule } from "@/modules/workspaces";
import { getFileName } from "@/utils/fs";
import { previewLine } from "@/utils/format";
import { promptRoundsModule, type PromptRoundRow } from "./prompt-rounds";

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

/** The widget a round was sent from; a row from before widgets were
 *  recorded (MET-251) stands alone. */
const widgetOf = (round: PromptRoundRow) => round.blobId ?? round.turnId;

export function roundNotifications(rows: {
  rounds: PromptRoundRow[];
  openWorkspaceKeys: ReadonlySet<string>;
  seen: ReadonlyMap<string, number>;
}): NotificationDraft<"prompt-round">[] {
  const lastSent = new Map<string, number>();
  for (const round of rows.rounds) {
    lastSent.set(widgetOf(round), Math.max(lastSent.get(widgetOf(round)) ?? 0, round.startedAt));
  }
  return rows.rounds.flatMap((round) => {
    const settled = round.status === "completed" || round.status === "error";
    if (!settled || round.settledAt === undefined) return [];
    if (!rows.openWorkspaceKeys.has(round.workspaceKey)) return [];
    const found = findings(round);
    const done = found.question
      ? round.left || lastSent.get(widgetOf(round))! > round.startedAt
      : round.settledAt <= lastSeenAt(rows.seen, { kind: "document", id: round.documentPath });
    if (done) return [];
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
      ready: () => Promise.all([rounds.preload(), seen.preload(), open.preload()]),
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
