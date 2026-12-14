/**
 * The command palette's contexts: what the tab in front and the sidebar's
 * workspace offer, listed above every other command. Each comes from the
 * same hook as the thing's right-click menu, so the two never drift.
 */
import { CommandGroup } from "@notefig/ui/command";
import { useSessionMenuActions } from "@/components/agent/session-actions";
import {
  useFileActions,
  type FileActionOptions,
} from "@/components/editor/file-actions";
import type { FileTreeMode } from "@/components/editor/file-tree";
import {
  CommandActionItems,
  type MenuActions,
} from "@/components/menu-actions";
import type { AgentTaskRow } from "@/modules/agents/agent-collections";
import { useTaskRow } from "@/modules/agents/react";
import { parseTabId } from "@/modules/tabs/tab-id";
import { getFileName } from "@/utils/fs";
import { deriveProjectName } from "@/hooks/use-recent-projects";

type OnRun = (run: () => void) => void;
type Tree = NonNullable<FileActionOptions["tree"]>;

export function PaletteContexts({
  activeTabId,
  workspacePath,
  workspaceActions,
  editFileTree,
  onRun,
}: {
  activeTabId: string | null;
  /** The sidebar's workspace, whose tree renames and deletes in place. */
  workspacePath: string;
  workspaceActions: MenuActions;
  editFileTree?: (mode: FileTreeMode) => void;
  onRun: OnRun;
}) {
  return (
    <CommandGroup>
      {activeTabId !== null && (
        <TabContext
          key={activeTabId}
          tabId={activeTabId}
          tree={editFileTree && { root: workspacePath, edit: editFileTree }}
          onRun={onRun}
        />
      )}
      <CommandActionItems
        context={deriveProjectName(workspacePath)}
        actions={workspaceActions}
        onRun={onRun}
      />
    </CommandGroup>
  );
}

/** What the tab in front offers; a new tab kind decides it here. */
function TabContext({
  tabId,
  tree,
  onRun,
}: {
  tabId: string;
  tree?: Tree;
  onRun: OnRun;
}) {
  const tab = parseTabId(tabId);
  switch (tab.kind) {
    case "file":
      return <FileContext path={tab.path} tree={tree} onRun={onRun} />;
    case "agent":
      return <AgentContext taskId={tab.taskId} onRun={onRun} />;
    case "release-notes":
      return null;
  }
}

function FileContext({
  path,
  tree,
  onRun,
}: {
  path: string;
  tree?: Tree;
  onRun: OnRun;
}) {
  return (
    <CommandActionItems
      context={getFileName(path)}
      actions={useFileActions(path, { tree })}
      onRun={onRun}
    />
  );
}

function AgentContext({ taskId, onRun }: { taskId: string; onRun: OnRun }) {
  const task = useTaskRow(taskId);
  return task ? <SessionContext task={task} onRun={onRun} /> : null;
}

/** Apart from AgentContext: its hook needs the task row loaded. */
function SessionContext({ task, onRun }: { task: AgentTaskRow; onRun: OnRun }) {
  return (
    <CommandActionItems
      context={task.title}
      actions={useSessionMenuActions(task)}
      onRun={onRun}
    />
  );
}
