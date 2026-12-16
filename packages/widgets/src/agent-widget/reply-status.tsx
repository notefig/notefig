/**
 * How the session is taking a widget's reply (MET-322), drawn as the prompt
 * widget draws its own round: while the turn runs, its status row (the
 * orb, the tool in flight, the agent's latest words, Stop) and a permission
 * it waits on, answered right here; once done, the answer as the prompt
 * widget's done face shows it (WidgetResponseView: its line, and the body
 * in markdown); a failed turn as its error row.
 */
import { useTranslation } from "react-i18next";
import { Square, X } from "lucide-react";
import { OrbLoader } from "@notefig/ui/orb-loader";
import { cn } from "@notefig/ui/utils";
import type { AgentEntry, AgentPermissionRequestRow, AgentTurn } from "@notefig/shared/agent";
import { ControlButton } from "../block-controls/control-button";
import { usePromptWidgetHost } from "../prompt/host-context";
import { deriveActiveToolLine, deriveLatestAssistantLine, deriveWidgetResponse } from "../prompt/state";
import { PermissionAsk } from "../prompt/ui/permission-ask";
import { WidgetResponseView } from "../prompt/ui/widget-response-view";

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
  mark,
}: {
  taskId: string;
  turn: AgentTurn | undefined | null;
  /** The turn's transcript, in order. */
  entries: AgentEntry[];
  permissions: AgentPermissionRequestRow[];
  /** The session's harness logo, leading the answer's line. */
  mark: React.ReactNode;
}) {
  const { t } = useTranslation();
  const status = turn?.status;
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
  if (!status) {
    return (
      <p className="px-2 py-1 text-xs text-muted-foreground" data-reply-status="sent">
        {t("proposalSent")}
      </p>
    );
  }
  return (
    <div data-reply-status={status}>
      <WidgetResponseView
        response={deriveWidgetResponse(entries)}
        fallbackText={deriveLatestAssistantLine(entries)}
        cancelled={status === "cancelled"}
        mark={mark}
      />
    </div>
  );
}

/** While the turn runs: the prompt widget's status row — the orb, the tool
 *  in flight (shimmering), the agent's latest words, Stop — and the
 *  permission it waits on. */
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
  const words = deriveLatestAssistantLine(entries) ?? t(queued ? "agentWidgetQueued" : "proposalSent");
  return (
    <div className="flex flex-col" data-reply-status="running">
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        <OrbLoader state="connecting" className="text-muted-foreground" />
        <div className="min-w-0 flex-1">
          {tool && <div className={cn("truncate text-xs font-medium capitalize", "shimmer text-muted-foreground")}>{tool}</div>}
          <div className="truncate text-[0.6875rem] text-muted-foreground">{words}</div>
        </div>
        <ControlButton title={t("agentStop")} aria-label={t("agentStop")} onClick={() => host.cancelTask(taskId)}>
          <Square className="fill-current" />
        </ControlButton>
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
