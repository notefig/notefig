/**
 * How the session is taking a widget's reply (MET-322), drawn as the prompt
 * widget draws its own round: while the turn runs, its status row (the
 * orb, the tool in flight, the agent's latest words, Stop) and a permission
 * it waits on, answered right here; once done, the agent's answer in
 * markdown, under the widget's one heading row; a failed turn as its
 * error row.
 */
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import type { AgentEntry, AgentPermissionRequestRow, AgentTurn } from "@notefig/shared/agent";
import { usePromptWidgetHost } from "../prompt/host-context";
import { deriveActiveToolLine, deriveLatestAssistantLine, deriveWidgetResponse } from "../prompt/state";
import { PermissionAsk } from "../prompt/ui/permission-ask";

/** Whether a turn is still under way. */
export function replyRunning(turn: AgentTurn | undefined | null): boolean {
  return turn?.status === "queued" || turn?.status === "running";
}

/** What became of the reply, under the widget's heading. */
export function ReplyStatus({
  taskId,
  turn,
  entries,
  permissions,
  sent,
}: {
  taskId: string;
  turn: AgentTurn | undefined | null;
  /** The turn's transcript, in order. */
  entries: AgentEntry[];
  permissions: AgentPermissionRequestRow[];
  /** What the user sent, when this run of the app sent it. */
  sent: string | null;
}) {
  const { t } = useTranslation();
  const status = turn?.status;
  if (replyRunning(turn)) {
    return <RunningReply taskId={taskId} queued={status === "queued"} entries={entries} permissions={permissions} sent={sent} />;
  }
  if (status === "error") {
    return (
      <div className="flex items-center gap-2 px-2.5 py-1.5" data-reply-status="error">
        <X className="size-3.5 shrink-0 text-destructive" />
        <span className="min-w-0 flex-1 truncate text-xs text-destructive">{t("agentWidgetFailed")}</span>
      </div>
    );
  }
  if (!status) {
    return (
      <p className="truncate px-2 pb-1.5 text-[0.6875rem] text-muted-foreground" data-reply-status="sent">
        {sent ?? t("proposalSent")}
      </p>
    );
  }
  return <DoneReply entries={entries} cancelled={status === "cancelled"} />;
}

/** The agent's answer, in markdown: the widget's heading is its heading. */
function DoneReply({ entries, cancelled }: { entries: AgentEntry[]; cancelled: boolean }) {
  const { t } = useTranslation();
  const { Markdown } = usePromptWidgetHost().slots;
  const text = deriveWidgetResponse(entries)?.markdown ?? deriveLatestAssistantLine(entries);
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
  sent,
}: {
  taskId: string;
  queued: boolean;
  entries: AgentEntry[];
  permissions: AgentPermissionRequestRow[];
  sent: string | null;
}) {
  const { t } = useTranslation();
  const host = usePromptWidgetHost();
  const permission = permissions[0];
  const tool = deriveActiveToolLine(entries);
  // The agent's latest words, else what was sent (the prompt widget's
  // teaser, then its prompt), else where the reply is.
  const words = deriveLatestAssistantLine(entries) ?? sent ?? t(queued ? "agentWidgetQueued" : "proposalSent");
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
