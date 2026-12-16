/**
 * How the session is taking a widget's reply (MET-322), drawn the way the
 * prompt widget draws its own round: while the turn runs, the orb and what
 * the agent is doing now (the tool in flight, or its latest words), with
 * Stop; a permission it waits on, answered right here; once done, the
 * agent's last line. The face puts it where its answered row says what
 * became of the reply.
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Square } from "lucide-react";
import { OrbLoader } from "@notefig/ui/orb-loader";
import { cn } from "@notefig/ui/utils";
import {
  sortEntriesChronologically,
  type AgentEntry,
  type AgentPermissionRequestRow,
  type AgentTurnStatus,
} from "@notefig/shared/agent";
import { ControlButton } from "../block-controls/control-button";
import { usePromptWidgetHost } from "../prompt/host-context";
import { deriveActiveToolLine, deriveLatestAssistantLine } from "../prompt/state";
import { PermissionAsk } from "../prompt/ui/permission-ask";

/** What became of a reply, for the face's answered row. */
export function ReplyStatus({ taskId, turnId }: { taskId: string; turnId: string | null }) {
  const host = usePromptWidgetHost();
  const { turn, entries, pendingPermissions } = host.useRound({ turnId, taskId });
  const sorted = useMemo(() => sortEntriesChronologically(entries), [entries]);
  const status = turn?.status;
  if (status === "queued" || status === "running") {
    return <RunningReply taskId={taskId} queued={status === "queued"} entries={sorted} permissions={pendingPermissions} />;
  }
  return <SettledReply status={status} said={status === "completed" ? deriveLatestAssistantLine(sorted) : null} />;
}

/** While the turn runs: the orb, what the agent is doing, Stop, and the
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
  const line = deriveActiveToolLine(entries);
  const words = line ?? deriveLatestAssistantLine(entries) ?? t(queued ? "agentWidgetQueued" : "proposalSent");
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1.5" data-reply-status="running">
      <span className="flex min-w-0 items-center gap-2">
        <OrbLoader state="connecting" className="text-muted-foreground" />
        <span className={cn("min-w-0 flex-1 truncate", line && "shimmer")}>{words}</span>
        <ControlButton title={t("agentStop")} aria-label={t("agentStop")} onClick={() => host.cancelTask(taskId)}>
          <Square className="fill-current" />
        </ControlButton>
      </span>
      {permission && (
        <PermissionAsk
          request={permission}
          pending={permissions.length}
          onAnswer={(optionId) => host.respondPermission(taskId, permission.id, optionId)}
          onAuto={() => host.autoApprove(taskId)}
          controls
        />
      )}
    </span>
  );
}

/** Once the turn ended: the agent's last line, or how it ended. */
function SettledReply({ status, said }: { status: AgentTurnStatus | undefined; said: string | null }) {
  const { t } = useTranslation();
  const text =
    status === "cancelled" ? t("agentWidgetStopped") : status === "error" ? t("agentWidgetFailed") : (said ?? t("proposalSent"));
  return (
    <span className="min-w-0 flex-1 truncate" data-reply-status={status ?? "sent"} title={said ?? undefined}>
      {text}
    </span>
  );
}
