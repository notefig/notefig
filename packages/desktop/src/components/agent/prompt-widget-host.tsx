/**
 * The app's implementation of @notefig/widgets' PromptWidgetHost — the one
 * place the prompt widget and this application are wired together.
 *
 * The widget package cannot import from the app (that is the point of the
 * extraction), so everything it needs from here arrives through this object:
 * the agent service, the live collections, the shared per-workspace session,
 * the workspace file index, the tab layout, and the four rendered surfaces
 * the app owns. If you are looking for "how does the widget do X", X is
 * either a method below or it never leaves the package.
 *
 * Constructed once and never rebuilt: the object identity feeds hook
 * dependency arrays inside the widget, so a fresh one per render re-runs its
 * effects — see the stability note on usePromptWidgetHost for the loop that
 * caused.
 */
import { useMemo, useRef } from "react";
import { useLiveQuery, eq, and } from "@tanstack/react-db";
import type {
  MentionCandidate,
  PromptRound,
  PromptWidgetHost,
  SessionOption,
  StoredRound,
} from "@notefig/widgets";
import { extractMentionPaths } from "@notefig/widgets";
import type { PromptContextPart, PromptExtras } from "@notefig/shared/agent";
import type { DirectiveContext } from "@/modules/directives";
import { AGENT_KV_NAMESPACE, trustKey } from "@/modules/agents/agents";
import { describeTaskMeta, useAgentTaskList } from "@/modules/agents/react";
import type { WorkspaceFiles } from "@/modules/files";
import type { Core } from "@notefig/core";
import {
  useActiveHarnesses,
  useDefaultHarness,
} from "@/hooks/use-harness-selection";
import { canOpenFile } from "@/modules/editors";
import { FileTypeIcon } from "@/components/editor/file-type-icon";
import { DirectiveIcon } from "./directive-icon";
import { HarnessLogo } from "./harness-logo";
import { Markdown } from "@/components/ui/markdown";
import { MarkdownFieldEditor } from "@/components/editor/markdown-field-editor";
import { useCore } from "@notefig/core/react";
import { storedRoundOf } from "@/modules/prompt-rounds";
import { rankFileRows } from "@/utils/file-score";
import { useKv } from "@/modules/kv/react";
import { path as pathutil, relativeTreePath } from "@/utils/path";
import { AuthCard } from "./auth-card";
import { formatTimeAgo } from "@/utils/format";
import { useDictationKey } from "@/modules/dictation/react";

/** Does this tree-domain token name a real file in the workspace? The
 *  workspace path must stay byte-identical to the collection's workspacePath
 *  (rows are keyed by NATIVE absolute paths derived from it), so the join
 *  reproduces that spelling exactly — no normalization anywhere here. */
type FileRows = Pick<WorkspaceFiles, "workspacePath" | "collections">;

/** A workspace's files while core has it open. */
function openFilesOf(core: Core, workspacePath: string): FileRows | undefined {
  return core.workspaces.isOpen(workspacePath)
    ? core.workspace(workspacePath).files
    : undefined;
}

function isWorkspaceFile(files: FileRows, token: string): boolean {
  const { workspacePath, collections } = files;
  const row = collections.metadata.get(
    pathutil.join(workspacePath, pathutil.fromTreePath(token)),
  );
  return row !== undefined && row.type === "file";
}

function searchWorkspaceFiles(
  files: FileRows,
  query: string,
  limit: number,
): MentionCandidate[] {
  const { metadata } = files.collections;
  // The raw collection holds directory rows too (useFileSearch skips them
  // too; a one-shot read must do it itself).
  const fileRows = metadata.toArray.filter((row) => row.type === "file");
  return rankFileRows(fileRows, query, {
    limit,
    filter: canOpenFile,
    matchAllWhenEmpty: true,
  });
}

/**
 * A prompt's @-mentions as resource_link context parts. URIs are file://
 * (not notefig://widget-context): the MCP server's resources/read only
 * decodes widget-context URIs, so mention links must be readable by the
 * harness's own file tools.
 */
export function mentionContextParts(
  files: FileRows | undefined,
  text: string,
): PromptContextPart[] {
  if (!files) return [];
  const { workspacePath } = files;
  const isFile = (token: string) => isWorkspaceFile(files, token);
  return extractMentionPaths(text, isFile).map((token) => ({
    kind: "resource_link" as const,
    path: pathutil.toFileUri(
      pathutil.join(workspacePath, pathutil.fromTreePath(token)),
    ),
    name: token,
  }));
}

/**
 * Where a directive is picked or sent: the prompt's session — the one
 * named, else the workspace's shared one — and its harness, else the one a
 * new session would use.
 */
export function directiveContext(
  core: Core,
  workspacePath: string,
  taskId: string | null,
  defaultHarnessId: string,
): DirectiveContext {
  const session = taskId ?? core.sharedSessions.peek(workspacePath);
  const harnessId =
    (session && core.agentStore.tasks.get(session)?.harnessId) || defaultHarnessId;
  return { workspacePath, taskId: session, harnessId };
}

/**
 * A finished prompt as it is sent: its directives taken out of the text
 * and turned into what it is sent with (`core.directives`), and the files it
 * mentions as context parts.
 */
export function promptToSend(
  core: Core,
  ctx: DirectiveContext,
  text: string,
): { text: string; extras: PromptExtras } {
  const resolved = core.directives.resolve(text, ctx);
  return {
    text: resolved.text,
    extras: {
      ...resolved.extras,
      contextParts: mentionContextParts(openFilesOf(core, ctx.workspacePath), resolved.text),
    },
  };
}

/**
 * The widget's bound round, as live rows. Sentinel ids keep the queries
 * unconditional: an unbound widget still runs them, matching nothing.
 */
function useRound({
  turnId,
  taskId,
}: {
  turnId: string | null;
  taskId: string | null;
}): PromptRound {
  const { agentStore: store } = useCore();
  const turnKey = turnId ?? " none";
  const taskKey = taskId ?? " none";
  const { data: turnRows = [] } = useLiveQuery(
    (q) =>
      q
        .from({ turn: store.turns })
        .where(({ turn }) => eq(turn.turnId, turnKey)),
    [turnKey],
  );
  const { data: taskRows = [] } = useLiveQuery(
    (q) =>
      q
        .from({ task: store.tasks })
        .where(({ task }) => eq(task.taskId, taskKey)),
    [taskKey],
  );
  const { data: entries = [] } = useLiveQuery(
    (q) =>
      q
        .from({ entry: store.entries })
        .where(({ entry }) => eq(entry.turnId, turnKey)),
    [turnKey],
  );
  const { data: taskTurns = [] } = useLiveQuery(
    (q) =>
      q
        .from({ turn: store.turns })
        .where(({ turn }) => eq(turn.taskId, taskKey)),
    [taskKey],
  );
  const { data: pendingPermissions = [] } = useLiveQuery(
    (q) =>
      q
        .from({ req: store.permissionRequests })
        .where(({ req }) =>
          and(eq(req.taskId, taskKey), eq(req.status, "pending")),
        ),
    [taskKey],
  );

  return {
    turn: turnRows[0],
    task: taskRows[0],
    entries,
    taskTurns,
    pendingPermissions,
  };
}

/** A widget's newest recorded round (core.promptRounds), as it changes. */
function useWidgetRound(widgetId: string): StoredRound | undefined {
  const { promptRounds } = useCore();
  const { data: rows = [] } = useLiveQuery(
    (q) =>
      q
        .from({ round: promptRounds.collection })
        .where(({ round }) => eq(round.blobId, widgetId)),
    [widgetId],
  );
  const newest = rows.reduce<(typeof rows)[number] | undefined>(
    (last, row) => (!last || row.startedAt > last.startedAt ? row : last),
    undefined,
  );
  return useMemo(() => (newest ? storedRoundOf(newest) : undefined), [newest]);
}

/** Live sessions for the widget's picker, newest first. */
/** The document a widget sent a turn's prompt from (its prompt round), or
 *  null for a turn no widget sent. One row, by key. */
function useRoundDocument(turnId: string | null): string | null {
  const { promptRounds } = useCore();
  const turnKey = turnId ?? " none";
  const { data: rows = [] } = useLiveQuery(
    (q) =>
      q
        .from({ round: promptRounds.collection })
        .where(({ round }) => eq(round.turnId, turnKey)),
    [turnKey],
  );
  return rows[0]?.documentPath ?? null;
}

function useSessionList(workspacePath: string): SessionOption[] {
  const metas = useAgentTaskList(workspacePath);
  return useMemo(
    () =>
      metas
        .filter(
          (meta) =>
            meta.task.status !== "error" &&
            meta.task.status !== "cancelled" &&
            meta.task.status !== "unavailable",
        )
        .map((meta) => ({
          taskId: meta.task.taskId,
          title: meta.task.title,
          description:
            describeTaskMeta(meta) ?? formatTimeAgo(meta.task.updatedAt),
          harnessId: meta.task.harnessId,
          colorSlot: meta.task.colorSlot,
          shapeSlot: meta.task.shapeSlot,
        })),
    [metas],
  );
}

const slots: PromptWidgetHost["slots"] = {
  Markdown,
  MarkdownEditor: MarkdownFieldEditor,
  // `bare`: the widget already wraps it in an equivalently-tinted card, so
  // it skips its own border/bg/padding.
  AuthCard: ({ task }) => <AuthCard task={task} bare controls />,
  FileIcon: FileTypeIcon,
  DirectiveIcon,
  HarnessLogo,
};

/** The workspace's "yes, agents may act here" gate. A real hook, called by
 *  the widget in its own component — NOT a closure over a `useKv` result,
 *  which would tie the host's identity to a value that changes every render
 *  (see the stability note on usePromptWidgetHost). */
function useTrust(workspacePath: string) {
  // Subscribed for reactivity; the answer and the grant are the facade's.
  useKv<boolean>(AGENT_KV_NAMESPACE).get(trustKey(workspacePath));
  const workspace = useCore().agents.workspace(workspacePath);
  return { isTrusted: workspace.isTrusted(), grant: workspace.trust };
}

/** The harness a new session would use, named for the widget's chrome. */
function useHarnessIdentity() {
  const { defaultHarness } = useDefaultHarness();
  return { id: defaultHarness.id, label: defaultHarness.label };
}

/** The harnesses a new conversation may start on, default first — the
 *  widget's explicit new-conversation entries come off the top of this
 *  list. Never empty: useActiveHarnesses falls back to the built-ins. */
function useHarnessList() {
  const { defaultHarness } = useDefaultHarness();
  const harnesses = useActiveHarnesses();
  return useMemo(
    () =>
      [
        defaultHarness,
        ...harnesses.filter((harness) => harness.id !== defaultHarness.id),
      ].map((harness) => ({ id: harness.id, label: harness.label })),
    [defaultHarness, harnesses],
  );
}

/**
 * Build the host. Workspace-agnostic: every method takes the workspace path
 * it applies to, so one instance serves every editor and chat tab in the app.
 *
 * The `use*` members are hooks the WIDGET calls from its own components —
 * they are passed here unbound on purpose, and must never be invoked inside
 * this function.
 *
 * IDENTITY IS PART OF THE CONTRACT. This object is a context value that the
 * widget lists in effect and callback dependency arrays, so it must be the
 * same object for the lifetime of the provider. It previously memoized on
 * `useKv(...)`, which returns a fresh object every render: the host changed
 * on every render, every consumer re-rendered, the node view's reachability
 * effect re-fired and hit the database, and the resulting collection updates
 * re-rendered this component — an unbounded loop.
 *
 * The rule that keeps it stable: nothing reactive may be captured in the
 * closure. Values that change are read from `latest` at call time, and
 * anything that needs to be reactive is exposed as a hook the widget calls
 * itself (useTrust, useDefaultHarness, useRound, useSessionList) — which is
 * also why the memo below has an empty dependency array.
 */
export function usePromptWidgetHost(): PromptWidgetHost {
  // Stable for the life of the app, so the memo below may close over it.
  const core = useCore();
  const { tabs, agents, sharedSessions, directives } = core;
  const { defaultHarness, setDefaultHarness } = useDefaultHarness();

  const latest = useRef({ defaultHarness, setDefaultHarness, tabs });
  latest.current = { defaultHarness, setDefaultHarness, tabs };

  return useMemo<PromptWidgetHost>(
    () => ({
      startOrGetSharedSession: async (path) =>
        (await sharedSessions.getOrStart(path, latest.current.defaultHarness))
          .taskId,
      adoptSession: (path, taskId) => sharedSessions.adopt(path, taskId),
      // Choosing a harness both starts the fresh session on it and remembers
      // it as the default — the sessions panel's split-button rule.
      dropSession: (path, harnessId) => {
        latest.current.setDefaultHarness(harnessId);
        sharedSessions.drop(path);
      },
      peekSession: (path) => sharedSessions.peek(path),
      isTaskReachable: (taskId) => agents.task(taskId).isReachable(),

      dispatchPrompt: ({ taskId, text, workspacePath: path, target }) => {
        const sent = promptToSend(
          core,
          directiveContext(core, path, taskId, latest.current.defaultHarness.id),
          text,
        );
        const { turnId } = agents
          .task(taskId)
          .promptFromWidget(sent.text, { ...target, workspacePath: path }, sent.extras);
        return { turnId, sentPrompt: sent.text };
      },
      // A widget the agent placed was acted on (MET-322): the reply is the
      // session's next prompt, as plain text — no document context rides
      // along, the reply names its widget and file itself.
      promptSession: ({ taskId, text, workspacePath: path, widget }) => {
        const { turnId } = agents.task(taskId).prompt(text);
        // Recorded as a prompt widget's round is (core.promptRounds), under
        // the widget's id: what was sent now, what it left once it settles.
        core.hooks.emit("widget:round-started", {
          blobId: widget.widgetId,
          taskId,
          turnId,
          workspacePath: path,
          documentPath: widget.documentPath,
          prompt: text,
          typedPrompt: widget.sent,
        });
        return { turnId };
      },
      cancelTask: (taskId) => void agents.task(taskId).cancel(),
      respondPermission: (taskId, requestId, optionId) =>
        agents.task(taskId).respondPermission(requestId, {
          outcome: { outcome: "selected", optionId },
        }),
      autoApprove: (taskId) => agents.task(taskId).autoApprove(),
      removeQueuedPrompt: (taskId, turnId) =>
        agents.task(taskId).removeQueuedPrompt(turnId),
      retryTurn: (taskId, turnId) => agents.task(taskId).retryTurn(turnId),
      ensureRuntime: () => agents.ensureRuntime(),

      useRound,
      useWidgetRound,
      useSessionList,
      useRoundDocument,
      useDefaultHarness: useHarnessIdentity,
      useHarnessList,
      useTrust,

      isWorkspaceFile: (path, token) => {
        const files = openFilesOf(core, path);
        return files ? isWorkspaceFile(files, token) : false;
      },
      searchWorkspaceFiles: (path, query, limit) => {
        const files = openFilesOf(core, path);
        return files ? searchWorkspaceFiles(files, query, limit) : [];
      },
      toRelativePath: relativeTreePath,

      directives: ({ workspacePath: path, taskId }) =>
        directives.sources(
          directiveContext(core, path, taskId, latest.current.defaultHarness.id),
        ),

      // Links in agent output open as every link does (ui/open-intent):
      // in place of the tab in front, a new tab when the gesture asks.
      openFile: (path, intent = "replace") =>
        void latest.current.tabs.open(path, { intent }),
      openAgentTab: (taskId, intent = "replace") =>
        latest.current.tabs.openAgent(taskId, { intent }),
      // Kept alive until it can land: the widget's claim on a new document
      // is ambient, so it waits out a live text entry (the tree's create
      // field closing) instead of being dropped on the first refusal.
      focusDocument: (documentPath, options) =>
        void latest.current.tabs.focus(documentPath, {
          reason: options.reason,
          steal: options.steal,
          when: "when-mounted",
        }),

      // Absent in roots without the dictation module (the marketing site).
      dictation: core.dictation,
      useDictationKey,
      slots,
    }),
    // Empty on purpose — see the identity note above. Everything that
    // changes is read from `latest` at call time.
    [],
  );
}
