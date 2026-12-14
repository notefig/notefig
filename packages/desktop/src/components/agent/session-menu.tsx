import { useTranslation } from "react-i18next";
import { Copy, RefreshCw, Terminal, Trash2 } from "lucide-react";
import { ContextMenuContent } from "@notefig/ui/context-menu";
import { OpenInNewTabIcon } from "@notefig/ui/open-intent";
import { copyTextToClipboard } from "@notefig/ui/clipboard";
import { useCore } from "@notefig/core/react";
import type { AgentTaskRow } from "@/modules/agents/agent-collections";
import { useSessionActions } from "@/modules/agents/react";
import { MenuActionItems, type MenuActions } from "@/components/menu-actions";

/**
 * What a session offers: open its chat in a new tab (where there is a row
 * to open it from), refresh from the harness store, copy the session id /
 * terminal resume command, delete. The right-click-then-click gesture is
 * deliberate enough that delete needs no extra confirm step (it replaced
 * the MET-91 two-step inline trash button).
 */
export function useSessionMenuActions(
  task: AgentTaskRow,
  onOpenInNewTab?: () => void,
): MenuActions {
  const { t } = useTranslation();
  const { agents } = useCore();
  const { canRefresh, sessionId, resume } = useSessionActions(task);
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
        icon: RefreshCw,
        disabled: !canRefresh,
        onSelect: () => void agents.task(task.taskId).refresh(),
      },
      {
        id: "copy-session-id",
        label: t("agentCopySessionId"),
        icon: Copy,
        disabled: sessionId === null,
        onSelect: () => void copyTextToClipboard(sessionId ?? ""),
      },
      ...(resume.supported
        ? [
            {
              id: "copy-resume-command",
              label: t("agentCopyResumeCommand"),
              icon: Terminal,
              disabled: resume.command === null,
              onSelect: () => void copyTextToClipboard(resume.command ?? ""),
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
export function SessionRowMenu(props: {
  task: AgentTaskRow;
  onOpenInNewTab: () => void;
}) {
  // The content mounts only while the menu is open, so a list of rows
  // doesn't each read the harnesses (`useSessionActions`) until one opens.
  return (
    <ContextMenuContent>
      <SessionRowMenuItems {...props} />
    </ContextMenuContent>
  );
}

function SessionRowMenuItems({
  task,
  onOpenInNewTab,
}: {
  task: AgentTaskRow;
  onOpenInNewTab: () => void;
}) {
  return (
    <MenuActionItems actions={useSessionMenuActions(task, onOpenInNewTab)} />
  );
}
