/**
 * How the session is taking a widget's reply (MET-322), drawn as the prompt
 * widget draws its own round: while the turn runs, the tool
 * in flight and the agent's latest words (the orb and Stop are in the
 * heading) and a permission it waits on, answered right here; once done,
 * the agent's answer in markdown, from the round's record (so it is back
 * after a reload, as a prompt widget's is); a failed turn as its error row.
 */
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import type { AgentEntry, AgentPermissionRequestRow, AgentTurn } from "@notefig/shared/agent";
import { usePromptWidgetHost } from "../prompt/host-context";
import { deriveActiveToolLine, deriveLatestAssistantLine, deriveWidgetResponse, type RoundOutcome } from "../prompt/state";
import type { StoredRound } from "../prompt/widgets-service";
import { PermissionAsk } from "../prompt/ui/permission-ask";

/** Whether a turn is still under way. */
export function replyRunning(turn: AgentTurn | undefined | null): boolean {
  return turn?.status === "queued" || turn?.status === "running";
}

/** How the round stands: its turn's live status while the turn row is
 *  there, else how its record says it ended. */
function roundStatus(turn: AgentTurn | undefined | null, stored: StoredRound | undefined): AgentTurn["status"] | undefined {
  if (turn) return turn.status;
  return stored && stored.status !== "live" ? stored.status : undefined;
}

/** What became of the reply, under the widget's heading: running, failed,
 *  not yet begun, or the agent's answer. */
export function ReplyStatus({
  taskId,
  turn,
  entries,
  permissions,
  stored,
}: {
  taskId: string;
  turn: AgentTurn | undefined | null;
  /** The turn's transcript, in order. */
  entries: AgentEntry[];
  permissions: AgentPermissionRequestRow[];
  /** The round as recorded: what outlives the turn's rows. */
  stored: StoredRound | undefined;
}) {
  return <ReplyOutcome taskId={taskId} turn={turn} entries={entries} permissions={permissions} stored={stored} />;
}

/** How the session took it: running, failed, not yet begun, or answered. */
function ReplyOutcome({
  taskId,
  turn,
  entries,
  permissions,
  stored,
}: {
  taskId: string;
  turn: AgentTurn | undefined | null;
  entries: AgentEntry[];
  permissions: AgentPermissionRequestRow[];
  stored: StoredRound | undefined;
}) {
  const { t } = useTranslation();
  const status = roundStatus(turn, stored);
  if (replyRunning(turn)) {
    return <RunningReply taskId={taskId} queued={status === "queued"} entries={entries} permissions={permissions} />;
  }
  if (status === "error") {
    return (
      <div className="flex items-center gap-2 px-2.5 py-1.5" data-reply-status="error">
        <X className="size-3.5 shrink-0 text-destructive" />
        <span className="min-w-0 flex-1 truncate text-xs text-destructive">{t("agentWidgetFailed")}</span>
      </div>
    );
  }
  // No turn row and no record: the turn is long over (its record kept a
  // week), or this machine never saw it. The file still says it was
  // answered; nothing more is known.
  if (!status && !turn) return null;
  if (!status) {
    return (
      <p className="truncate px-2 pb-1.5 text-[0.6875rem] text-muted-foreground" data-reply-status="sent">
        {t("agentWidgetSent")}
      </p>
    );
  }
  return <DoneReply entries={entries} outcome={stored?.outcome ?? null} cancelled={status === "cancelled"} />;
}

/** The agent's answer, in markdown: the widget's heading is its heading.
 *  Read from what the round left as recorded, else from its live rows. */
function DoneReply({
  entries,
  outcome,
  cancelled,
}: {
  entries: AgentEntry[];
  outcome: RoundOutcome | null;
  cancelled: boolean;
}) {
  const { t } = useTranslation();
  const { Markdown } = usePromptWidgetHost().slots;
  const text = outcome
    ? (outcome.response?.markdown ?? outcome.summary)
    : (deriveWidgetResponse(entries)?.markdown ?? deriveLatestAssistantLine(entries));
  return (
    <div className="px-2 pb-1" data-reply-status={cancelled ? "cancelled" : "completed"}>
      {text ? (
        <Markdown text={text} className="max-h-80 overflow-y-auto text-xs leading-relaxed text-foreground/80" />
      ) : (
        <p className="text-xs text-muted-foreground">{t(cancelled ? "agentWidgetStopped" : "promptBlobDone")}</p>
      )}
    </div>
  );
}

/** While the turn runs, under the heading (which has the orb and Stop):
 *  the prompt widget's status lines — the tool in flight (shimmering), the
 *  agent's latest words — and the permission it waits on. */
function RunningReply({
  taskId,
  queued,
  entries,
  permissions,
}: {
  taskId: string;
  queued: boolean;
  entries: AgentEntry[];
  permissions: AgentPermissionRequestRow[];
}) {
  const { t } = useTranslation();
  const host = usePromptWidgetHost();
  const permission = permissions[0];
  const tool = deriveActiveToolLine(entries);
  // The agent's latest words, else where the reply is.
  const words = deriveLatestAssistantLine(entries) ?? t(queued ? "agentWidgetQueued" : "agentWidgetSent");
  return (
    <div className="flex flex-col" data-reply-status="running">
      <div className="min-w-0 px-2 pb-1.5">
        {tool && <div className="shimmer truncate text-xs font-medium capitalize text-muted-foreground">{tool}</div>}
        <div className="truncate text-[0.6875rem] text-muted-foreground">{words}</div>
      </div>
      {permission && (
        <div className="px-2.5 pb-2">
          <PermissionAsk
            request={permission}
            pending={permissions.length}
            onAnswer={(optionId) => host.respondPermission(taskId, permission.id, optionId)}
            onAuto={() => host.autoApprove(taskId)}
            controls
          />
        </div>
      )}
    </div>
  );
}
