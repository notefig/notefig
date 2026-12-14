/**
 * Tab types — the render registry. One entry per `TabKind` says what a tab
 * of that kind is called, what goes inside it, and what it offers the
 * command palette while it is up (`useActionContext`); `useTabElements`
 * turns the open tab ids into `<Dockable.Tab>` elements from those entries.
 *
 * The pairing with `tab-controllers.ts` is deliberate: that module is what a
 * tab type exposes to the app, this one is what it shows. Adding a tab type
 * means an id scheme (`tab-id.ts`), a controller, and an entry here — no
 * edits to the workspace shell, the hotkeys, or the focus layer.
 */
import {
  useContext,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Dockable } from "@/components/dockable";
import type { TabProps } from "@/components/dockable";
import { useCore } from "@notefig/core/react";
import { AgentChatTab } from "@/components/agent/agent-chat-tab";
import { sessionMenuActions } from "@/components/agent/session-actions";
import { FileTreeContext, fileActions } from "@/components/editor/file-actions";
import { useActionContext } from "@/modules/action-contexts/react";
import { ReleaseNotesTab } from "@/components/release-notes-tab";
import { PolymorphicEditor } from "@/components/editor/polymorphic-editor";
import { useOpenFileRows } from "@/modules/files/react";
import { useWorkspaceOfPath } from "@/modules/workspaces/react";
import type { AgentTaskRow } from "@/modules/agents/react";
import { useProjectSettings } from "@/modules/project-settings/react";
import type { FileEntry } from "@/utils/fs";
import { getFileName } from "@/utils/fs";
import { latestReleaseTitle } from "@/utils/release-notes";
import {
  agentTabId,
  parseTabId,
  type TabKind,
  type TabRef,
} from "@/modules/tabs/tab-id";

/** Everything the open tabs need in order to render, gathered once. */
export interface TabRenderContext {
  /** Task rows for the open agent tabs. */
  agentTaskRows: AgentTaskRow[];
  closeTab: (tabId: string) => void;
}

/** The render context plus what the registry resolves for itself. */
interface ResolvedTabRenderContext extends TabRenderContext {
  /** Version-stamped title of the bundled release notes. */
  releaseNotesTitle: string;
}

/**
 * A tab ready to render. `deps` is what the built element depends on: while
 * those values are unchanged the element is reused as-is, so an unrelated
 * tab's data churn can't re-render this one.
 */
interface BuiltTab {
  name: string;
  content: ReactNode;
  deps: unknown[];
  /** Hidden rather than unmounted while another tab is selected. */
  keepMounted?: boolean;
}

interface TabTypeDefinition<K extends TabKind> {
  /** null when the tab's backing row isn't loaded (or is gone): renders
   *  nothing this pass — `useWorkspaceTabs` prunes ids that stay missing. */
  build(
    ref: Extract<TabRef, { kind: K }>,
    context: ResolvedTabRenderContext,
  ): BuiltTab | null;
}

/**
 * A file tab resolves its own workspace: the dock is one layout over every
 * open workspace, so the tab — not the shell — knows which tree the file
 * is in, joins that workspace's rows, and applies that project's text
 * direction. A file in no open workspace renders nothing and is pruned by
 * `useWorkspaceTabs`.
 */
function FileTab({ path }: { path: string }) {
  const workspacePath = useWorkspaceOfPath(path);
  if (workspacePath === null) return null;
  return <FileTabInWorkspace path={path} workspacePath={workspacePath} />;
}

function FileTabInWorkspace({
  path,
  workspacePath,
}: {
  path: string;
  workspacePath: string;
}) {
  const [row] = useOpenFileRows(workspacePath, [path]);
  const { settings } = useProjectSettings(workspacePath);
  const core = useCore();
  const tree = useContext(FileTreeContext);
  useActionContext(path, getFileName(path), () =>
    fileActions(core, path, { tree }),
  );
  if (!row) return null;
  return (
    <div dir={settings.direction} className="contents">
      <PolymorphicEditor
        file={row as FileEntry}
        basePath={workspacePath}
        isContentLoaded={row.isContentLoaded}
        contentError={row.contentError}
      />
    </div>
  );
}

const fileTab: TabTypeDefinition<"file"> = {
  build(ref) {
    return {
      name: getFileName(ref.path),
      deps: [ref.path],
      content: <FileTab path={ref.path} />,
      // Remounting an editor resets its node views and re-registers its
      // menus' plugins, rebuilding the whole document's DOM and every
      // plugin view: hundreds of ms per switch on a long document.
      keepMounted: true,
    };
  },
};

function AgentTab({ taskId, title }: { taskId: string; title: string }) {
  const core = useCore();
  useActionContext(agentTabId(taskId), title, () => {
    const task = core.agentStore.tasks.get(taskId);
    return task ? sessionMenuActions(core, task) : [];
  });
  return <AgentChatTab taskId={taskId} />;
}

const agentTab: TabTypeDefinition<"agent"> = {
  build(ref, { agentTaskRows }) {
    const task = agentTaskRows.find(
      (candidate) => candidate.taskId === ref.taskId,
    );
    if (!task) return null;

    return {
      // Session titles are first-prompt text (up to 60 chars) — far wider
      // than file names, so give tabs a much shorter ellipsis.
      name:
        task.title.length > 24
          ? `${task.title.slice(0, 23).trimEnd()}…`
          : task.title,
      // Only the title is read here; the tab subscribes to everything else
      // about the session itself.
      deps: [ref.taskId, task.title],
      content: <AgentTab taskId={ref.taskId} title={task.title} />,
    };
  },
};

const releaseNotesTab: TabTypeDefinition<"release-notes"> = {
  build(_ref, { releaseNotesTitle }) {
    return {
      name: releaseNotesTitle,
      deps: [releaseNotesTitle],
      content: <ReleaseNotesTab />,
    };
  },
};

const TAB_TYPES: { [K in TabKind]: TabTypeDefinition<K> } = {
  file: fileTab,
  agent: agentTab,
  "release-notes": releaseNotesTab,
};

function buildTab(
  tabId: string,
  context: ResolvedTabRenderContext,
): BuiltTab | null {
  const ref = parseTabId(tabId);
  switch (ref.kind) {
    case "file":
      return TAB_TYPES.file.build(ref, context);
    case "agent":
      return TAB_TYPES.agent.build(ref, context);
    case "release-notes":
      return TAB_TYPES["release-notes"].build(ref, context);
  }
}

function sameDeps(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
}

/**
 * The open tab ids, rendered. Elements are cached per tab id and only
 * rebuilt when that tab's own `deps` change: React then bails out of
 * re-rendering the tabs that didn't change, which matters because a
 * streaming agent session and a typing-driven document row both update
 * many times a second.
 */
export function useTabElements(
  openTabs: string[],
  context: TabRenderContext,
): ReactElement<TabProps>[] {
  const cache = useRef(
    new Map<string, { deps: unknown[]; element: ReactElement<TabProps> }>(),
  );
  const { t } = useTranslation();
  const releaseNotesTitle = latestReleaseTitle ?? t("releaseNotesTitle");
  const { agentTaskRows, closeTab } = context;

  return useMemo(() => {
    const resolved: ResolvedTabRenderContext = {
      agentTaskRows,
      releaseNotesTitle,
      closeTab,
    };
    const next = new Map<
      string,
      { deps: unknown[]; element: ReactElement<TabProps> }
    >();
    const elements: ReactElement<TabProps>[] = [];

    for (const tabId of openTabs) {
      const built = buildTab(tabId, resolved);
      if (!built) continue;

      const deps = [...built.deps, built.name, closeTab];
      const cached = cache.current.get(tabId);
      const element =
        cached && sameDeps(cached.deps, deps)
          ? cached.element
          : ((
              <Dockable.Tab
                key={tabId}
                id={tabId}
                name={built.name}
                // closeTab is a functional layout update rather than a
                // closure over `layout`, so this element stays stable
                // across tab selects and drags.
                onClose={() => closeTab(tabId)}
                keepMounted={built.keepMounted}
              >
                {built.content}
              </Dockable.Tab>
            ) as ReactElement<TabProps>);

      next.set(tabId, { deps, element });
      elements.push(element);
    }

    cache.current = next;
    return elements;
  }, [openTabs, agentTaskRows, releaseNotesTitle, closeTab]);
}
