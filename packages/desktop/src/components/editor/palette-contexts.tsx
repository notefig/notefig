/**
 * The command palette's contexts: what the tab in front and the sidebar's
 * workspace offer, listed above every other command as "notes.md › Copy
 * path". Each comes from the same hook as the thing's right-click menu, so
 * the two never drift; the palette shows only what can run now.
 */
import { ChevronRight } from "lucide-react";
import { CommandGroup, CommandItem } from "@notefig/ui/command";
import { useSessionMenuActions } from "@/components/agent/session-menu";
import { useFileActions } from "@/components/editor/file-actions";
import type { FileTreeMode } from "@/components/editor/file-tree";
import type { MenuActions } from "@/components/menu-actions";
import type { AgentTaskRow } from "@/modules/agents/agent-collections";
import { useTaskRow } from "@/modules/agents/react";
import { parseTabId, type TabKind, type TabRef } from "@/modules/tabs/tab-id";
import { getFileName } from "@/utils/fs";

interface PaletteContextProps {
  /** Run an action: the palette closes after. */
  onRun: (run: () => void) => void;
  /** The sidebar's workspace, whose tree renames and deletes in place. */
  workspacePath: string;
  editFileTree?: (mode: FileTreeMode) => void;
}

/** One context's actions, each named after it. */
function ContextItems({
  name,
  actions,
  onRun,
}: {
  name: string;
  actions: MenuActions;
  onRun: PaletteContextProps["onRun"];
}) {
  return actions.flat().map(
    (action) =>
      !action.disabled && (
        <CommandItem
          key={action.id}
          value={`${name} › ${action.label}`}
          onSelect={() => onRun(action.onSelect)}
          className={`flex items-center gap-2 cursor-pointer${action.destructive ? " text-destructive data-[selected=true]:text-destructive" : ""}`}
        >
          <action.icon className="w-4 h-4 shrink-0 opacity-70" />
          <span className="min-w-0 max-w-[45%] truncate text-muted-foreground">
            {name}
          </span>
          <ChevronRight className="size-3! shrink-0 text-muted-foreground/60 rtl:rotate-180" />
          <span className="truncate">{action.label}</span>
        </CommandItem>
      ),
  );
}

function FileTabContext({
  tab: { path },
  onRun,
  workspacePath,
  editFileTree,
}: PaletteContextProps & { tab: Extract<TabRef, { kind: "file" }> }) {
  const actions = useFileActions(path, {
    tree: editFileTree && { root: workspacePath, edit: editFileTree },
  });
  return <ContextItems name={getFileName(path)} actions={actions} onRun={onRun} />;
}

function AgentTabContext({
  tab: { taskId },
  onRun,
}: PaletteContextProps & { tab: Extract<TabRef, { kind: "agent" }> }) {
  const task = useTaskRow(taskId);
  return task ? <SessionContext task={task} onRun={onRun} /> : null;
}

function SessionContext({
  task,
  onRun,
}: {
  task: AgentTaskRow;
  onRun: PaletteContextProps["onRun"];
}) {
  return (
    <ContextItems
      name={task.title}
      actions={useSessionMenuActions(task)}
      onRun={onRun}
    />
  );
}

/** Each tab kind's context; a new kind decides here what it offers. */
const TAB_CONTEXTS: {
  [K in TabKind]:
    | React.ComponentType<PaletteContextProps & { tab: Extract<TabRef, { kind: K }> }>
    | null;
} = {
  file: FileTabContext,
  agent: AgentTabContext,
  "release-notes": null,
};

export function PaletteContexts({
  activeTabId,
  workspace,
  ...props
}: PaletteContextProps & {
  activeTabId: string | null;
  /** The sidebar workspace's own context. */
  workspace: { name: string; actions: MenuActions };
}) {
  const tab = activeTabId === null ? null : parseTabId(activeTabId);
  const TabContext = tab && (TAB_CONTEXTS[tab.kind] as React.ComponentType<
    PaletteContextProps & { tab: TabRef }
  > | null);
  return (
    <CommandGroup>
      {tab && TabContext && <TabContext key={tab.tabId} tab={tab} {...props} />}
      <ContextItems {...workspace} onRun={props.onRun} />
    </CommandGroup>
  );
}
