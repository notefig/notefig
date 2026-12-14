import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderX } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@notefig/ui/alert-dialog";
import { useCore } from "@notefig/core/react";
import { isWorking } from "@/modules/agents/agent-collections";
import { deriveProjectName } from "@/hooks/use-recent-projects";
import { workspaceKey } from "@/utils/path";
import type { MenuActions } from "@/modules/action-contexts";
import { useActionContext } from "@/modules/action-contexts/react";

interface PendingClose {
  path: string;
  name: string;
  runningCount: number;
}

/**
 * What a workspace offers, from its chip's right-click menu and the command
 * palette: closing it, with the one interruption that matters: a workspace
 * with agent tasks mid-run asks first (closing demotes them to restorable
 * sessions); an idle one closes at once (MET-177). `dialog` is that
 * question, for the caller to render.
 */
export function useWorkspaceActions(): {
  actionsOf: (path: string) => MenuActions;
  dialog: React.ReactNode;
} {
  const { t } = useTranslation();
  const core = useCore();
  const [pending, setPending] = useState<PendingClose | null>(null);

  // Counted on the click, so nothing holding these actions re-renders on
  // every task change.
  const requestClose = (path: string) => {
    const key = workspaceKey(path);
    const runningCount = core.agentStore.tasks.toArray.filter(
      (task) => isWorking(task) && workspaceKey(task.workspacePath) === key,
    ).length;
    if (runningCount === 0) {
      void core.workspace(path).close();
      return;
    }
    setPending({ path, name: deriveProjectName(path), runningCount });
  };

  const dialog = (
    <CloseWorkspaceDialog
      pending={pending}
      onCancel={() => setPending(null)}
      onConfirm={(path) => {
        void core.workspace(path).close();
        setPending(null);
      }}
    />
  );

  const actionsOf = (path: string): MenuActions => [
    [
      {
        id: "close-workspace",
        label: t("closeWorkspaceAction"),
        icon: FolderX,
        onSelect: () => requestClose(path),
      },
    ],
  ];

  return { actionsOf, dialog };
}

/** Offers the workspace's actions to the command palette while it is the
 *  sidebar's, with the question closing it may ask. */
export function WorkspaceActionContext({ path }: { path: string }) {
  const { actionsOf, dialog } = useWorkspaceActions();
  useActionContext(path, deriveProjectName(path), () => actionsOf(path));
  return dialog;
}

/** Confirmation shown only when closing would interrupt running tasks. */
function CloseWorkspaceDialog({
  pending,
  onCancel,
  onConfirm,
}: {
  pending: PendingClose | null;
  onCancel: () => void;
  onConfirm: (path: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("closeWorkspaceTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("closeWorkspaceBody", {
              name: pending?.name ?? "",
              count: pending?.runningCount ?? 0,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (pending) onConfirm(pending.path);
            }}
          >
            {t("closeWorkspaceConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
