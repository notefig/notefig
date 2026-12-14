import { Hash, RotateCw, SquareTerminal, Trash2 } from "lucide-react";
import { ContextMenuContent } from "@notefig/ui/context-menu";
import { OpenInNewTabIcon } from "@notefig/ui/open-intent";
import { copyTextToClipboard } from "@notefig/ui/clipboard";
import type { Core } from "@notefig/core";
import { useCore } from "@notefig/core/react";
import type { MenuActions } from "@/modules/action-contexts";
import type { AgentTaskRow } from "@/modules/agents/agent-collections";
import { resumeCommandOf } from "@/modules/agents/harness-settings";
import { MenuActionItems } from "@/components/menu-actions";
import i18n from "@/utils/intl";

/**
 * What a session offers: open its chat in a new tab (where there is a row
 * to open it from), refresh from the harness store, copy the session id /
 * terminal resume command, delete. The right-click-then-click gesture is
 * deliberate enough that delete needs no extra confirm step (it replaced
 * the MET-91 two-step inline trash button).
 */
export function sessionMenuActions(
  { agents, harnesses }: Pick<Core, "agents" | "harnesses">,
  task: AgentTaskRow,
  onOpenInNewTab?: () => void,
): MenuActions {
  const { t } = i18n;
  // The raw ACP session id (harness-minted, not the task id); null until
  // the session handshake has completed.
  const sessionId = task.sessionId ?? null;
  const resume = resumeCommandOf(task, harnesses.collection.values());
  return [
    onOpenInNewTab
      ? [
          {
            id: "open-in-new-tab",
            label: t("openInNewTab"),
            icon: OpenInNewTabIcon,
            onSelect: onOpenInNewTab,
          },
        ]
      : [],
    [
      {
        id: "refresh",
        label: t("agentRefreshSession"),
        icon: RotateCw,
        // Between turns only: mid-turn the session can't be reloaded (and
        // the fork hazard says it must not be); "starting" is already a
        // load in flight, and error/unavailable have no live session.
        disabled: !["idle", "cancelled", "restored"].includes(task.status),
        onSelect: () => void agents.task(task.taskId).refresh(),
      },
      {
        id: "copy-session-id",
        label: t("agentCopySessionId"),
        icon: Hash,
        disabled: sessionId === null,
        onSelect: () => void copyTextToClipboard(sessionId ?? ""),
      },
      ...(resume !== undefined
        ? [
            {
              id: "copy-resume-command",
              label: t("agentCopyResumeCommand"),
              icon: SquareTerminal,
              disabled: resume === null,
              onSelect: () => void copyTextToClipboard(resume ?? ""),
            },
          ]
        : []),
    ],
    [
      {
        id: "delete",
        label: t("agentDeleteSession"),
        icon: Trash2,
        destructive: true,
        onSelect: () => void agents.task(task.taskId).delete(),
      },
    ],
  ];
}

/** A session row's right-click menu. */
export function SessionMenu(props: {
  task: AgentTaskRow;
  onOpenInNewTab: () => void;
}) {
  // The content mounts only while the menu is open, so a list of rows
  // doesn't each work out their actions until one opens.
  return (
    <ContextMenuContent>
      <SessionMenuItems {...props} />
    </ContextMenuContent>
  );
}

function SessionMenuItems({
  task,
  onOpenInNewTab,
}: {
  task: AgentTaskRow;
  onOpenInNewTab: () => void;
}) {
  return (
    <MenuActionItems
      actions={sessionMenuActions(useCore(), task, onOpenInNewTab)}
    />
  );
}
