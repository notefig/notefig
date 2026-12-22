/**
 * Entity handles for agent state — the one way code outside `agent/`
 * touches tasks, turns and interactions (also `core.agents`). Handles carry
 * actions + identity; reads keep flowing through the collections /
 * `useLiveQuery` (handles are not a second state cache).
 *
 * The runtime in `agent-service.ts` is the implementation — this module
 * reorganizes access to it, it does not duplicate its logic. Nothing
 * outside `agent/` reaches the runtime.
 */
import {
  newTurnId,
  type HarnessDefinition,
  type PromptExtras,
  type RequestPermissionResponse,
  type TurnOutcome,
} from "@notefig/shared/agent";
import { isRevivable, type AgentStore, type AgentTaskRow, type AgentTurn } from "./agent-collections";
import type { AgentRuntime } from "./agent-service";
import { encodeWidgetContextUri } from "@notefig/agent";
import type { KvApi } from "@/modules/kv";
import { workspaceKey } from "@/utils/path";
import { talksToMock } from "./mock-mode";

export type ActionResult = { ok: true } | { ok: false; error: string };

export type PromptHandle = { turnId: string; completed: Promise<TurnOutcome> };

const NOT_STARTED: TurnOutcome = {
  status: "error",
  error: "agent task is not started",
};

export interface AgentTaskHandle {
  readonly taskId: string;
  /**
   * Enqueue a prompt — infallible, never throws. A missing/disposed task
   * returns a handle whose `completed` is already resolved as an error.
   */
  prompt(text: string, options?: PromptExtras & { front?: boolean }): PromptHandle;
  /**
   * The chat's send: into the running turn when the harness can take it
   * there (ACP steering, MET-311), otherwise exactly `prompt`. A steered
   * message is an ordinary user entry of that turn, and the handle follows
   * that turn. Infallible like `prompt`.
   */
  steerOrPrompt(text: string, options?: PromptExtras): PromptHandle;
  /**
   * The in-document widget's send path (MET-68): callers hand over plain
   * editor-derived facts (document path, ProseMirror position, whether the
   * doc is empty) — this method owns turning that into either an embedded
   * "author into this empty doc" framing sentence, or a `resource_link`
   * pointing at a self-contained widget-context resource URI (see
   * widget-context-uri.ts), so no MCP/ACP-shaped types need to reach into
   * the React layer.
   */
  promptFromWidget(
    text: string,
    widget: {
      /** The widget sending: the context link finds its document through
       *  it, wherever the file has moved by the time the agent reads. */
      blobId?: string;
      /** The workspace the widget's document is in. */
      workspacePath: string;
      /** The document, absolute or relative to `workspacePath`. */
      path: string;
      pos: number;
      isDocEmpty: boolean;
      /** The selection the widget was summoned over (doc references) —
       *  quoted into the prompt text as a markdown blockquote, with its
       *  capture-time range riding the context URI so the agent can hand
       *  the same from/to to `document_read_range`. */
      reference?: { text: string; from: number; to: number };
    },
    /** What rides along with the widget context: file @-mentions (MET-80)
     *  as context parts — kept even on the empty-doc branch, which otherwise
     *  carries none — and the prompt's directives (commands, settings). */
    extras?: PromptExtras,
  ): PromptHandle;
  /** Compact the session's context with its harness's own command, queued
   *  like any prompt. An error for a harness that has none. */
  compact(): PromptHandle | { error: string };
  /** Remove one queued (not yet running) prompt. */
  removeQueuedPrompt(turnId: string): void;
  /**
   * Run a failed turn again: on this session, sent as it was the first
   * time. A session whose agent exited is restarted for it. False when the
   * turn isn't a failed one of this session or the session is gone — the
   * caller starts over somewhere else.
   */
  retryTurn(turnId: string): boolean;
  /**
   * Can this task still be prompted? True for a live runtime and for a
   * restored row that `prompt` would revive via session/load (MET-163: a
   * widget persisted in a document outlives the runtime that served it, and
   * must tell "your session is gone" apart from "your session is asleep").
   *
   * Async because a missing row only means "gone" once boot reconciliation
   * has settled — before that the collection may still be loading. Even
   * then a false answer means "route this prompt at a new session", never
   * "delete the user's widget": wiped storage answers false for everything.
   */
  isReachable(): Promise<boolean>;
  cancel(): Promise<ActionResult>;
  /**
   * Cancel the running turn and, if the agent had not answered yet, remove
   * it from the transcript (Escape-to-restore, MET-94). True when it was
   * forgotten: the caller puts the prompt back in the composer.
   */
  cancelTurnAndForget(): Promise<boolean>;
  /** Bring a restored session back to life (session/load); a no-op for a
   *  live one. */
  revive(): void;
  /** Pull the harness's session store back in: re-sync a live task in
   *  place, or revive a restored one. Failures land on the row. */
  refresh(): void;
  /** Remove the session everywhere: runtime, transcript, persisted row. */
  delete(): Promise<void>;
  /** Show its chat tab. */
  open(): void;
  /** Its row, or undefined if there is none (deleted, or never started). */
  get(): AgentTaskRow | undefined;
  /**
   * The agent names the session (`session_rename`): a live task only, once,
   * and to a name no other session in the workspace has. Refusals come back
   * as values worded for the agent.
   */
  rename(title: string): ActionResult;
  respondPermission(
    requestId: string,
    response: RequestPermissionResponse,
  ): ActionResult;
  /** Set permissions to auto, from a permission ask: the session's requests
   *  are granted without asking from now on (as `@permissions:auto`, until
   *  `@permissions:ask`), the ones waiting now included. */
  autoApprove(): ActionResult;
  /**
   * ACP `authenticate` with one of the task row's `authMethods`, retrying
   * the held prompt on success. Out-of-band methods (terminal logins)
   * reject — the caller falls back to showing instructions.
   */
  authenticate(methodId: string): Promise<ActionResult>;
  /**
   * Sign in with the harness's own login command (MET-304) and retry the
   * held prompt once it succeeds. Resolves when the user has finished in
   * the browser, or with why not.
   */
  logIn(): Promise<ActionResult>;
  /** "I've signed in": retry the held prompt on a new process, which reads
   *  the new login (`AgentRuntime.retryAfterSignIn`). */
  retryAfterAuth(): ActionResult;
  /**
   * Switch one of the session's settings (mode, model, …) to `value` —
   * the composer's pickers (MET-81). Reads come off the task row's
   * `configOptions`; a restored row revives first. Rejections come back as
   * values and leave the row showing the real current value.
   */
  setConfigOption(optionId: string, value: string): Promise<ActionResult>;
}

export interface AgentTurnHandle {
  readonly turnId: string;
  /** Current row, or undefined if the turn/task has been disposed and its
   *  rows cleared. */
  get(): AgentTurn | undefined;
}

/** What a user-started session came to (`workspace(ws).start`). */
export type StartResult =
  | { status: "started"; taskId: string }
  /** First session in this workspace: confirm with the user, `trust()`,
   *  then start again. Nothing was started. */
  | { status: "needs-trust" }
  /** Nowhere to run it (the web with no paired machine); the user has
   *  been told how to connect one. */
  | { status: "no-runtime" }
  /** The workspace closed while the start waited; nothing was started. */
  | { status: "closed" };

export interface AgentWorkspaceHandle {
  readonly workspacePath: string;
  /**
   * The user starts a session: the runtime gate, then the trust gate, then
   * the task, whose chat tab opens at once. The row exists (status
   * "starting") before the spawn and handshake finish; a failed start
   * shows on the row as "error". Waits only for the saved trust answers to
   * load, which on a warm app they already have.
   */
  start(harness: HarnessDefinition): Promise<StartResult>;
  /** Whether the user has agreed to run agents in this workspace. */
  isTrusted(): boolean;
  trust(): void;
  /**
   * Start a task with no gates and no tab: for code that already holds
   * the user's go-ahead (a widget's send). `started` settles when it can
   * be prompted.
   */
  startTask(harness: HarnessDefinition): {
    taskId: string;
    started: Promise<void>;
  };
  /** Start one and wait until it can be prompted (the subagent pattern). */
  createTask(harness: HarnessDefinition): Promise<AgentTaskHandle>;
  /** Ids of the live tasks (none until one starts). Driven by id. */
  liveTaskIds(): string[];
}

/** Where a workspace's "run agents here" answer is kept (KV "agent"). */
export const AGENT_KV_NAMESPACE = "agent";
export function trustKey(workspacePath: string): string {
  return `trust:${workspaceKey(workspacePath)}`;
}


/** The agents facade — `core.agents`. */
export interface AgentsApi {
  task(taskId: string): AgentTaskHandle;
  turn(turnId: string): AgentTurnHandle;
  workspace(workspacePath: string): AgentWorkspaceHandle;
  /**
   * Whether a new session can run here: always on desktop; on the web only
   * with a paired machine (otherwise the user is shown how to pair one).
   * Call before starting a task, not before prompting a live one.
   */
  ensureRuntime(): boolean;
  /**
   * Whether a session on this harness can start now, saying nothing when it
   * can't: the mock always; any other once there is a machine to run it
   * (always on desktop, on the web with a paired one connected).
   */
  canStart(harnessId: string): boolean;
  /** Fires when `canStart` may answer differently (a machine connected or
   *  dropped); returns the unsubscribe. */
  onCanStartChange(listener: () => void): () => void;
  /** Resolves once persisted task rows match this session (see
   *  AgentRuntime.whenReconciled); starts that if nothing has yet. */
  whenReconciled(): Promise<void>;
  /** Dispose a workspace's live tasks (it closed); sessionful rows demote
   *  to "restored". */
  disposeWorkspace(workspacePath: string): Promise<void>;
  /** The same for every workspace at once (the tunnel dropped). */
  disposeAll(): Promise<void>;
}

/** What the facade is built from. */
export interface AgentsDeps {
  runtime: AgentRuntime;
  store: AgentStore;
  kv: Pick<KvApi, "collection" | "write">;
  openAgentTab(taskId: string): void;
  isOpen(workspacePath: string): boolean;
  /** The machine agents run on: whether it's reachable now, when that
   *  changes (the tunnel, on the web; always reachable on desktop), and
   *  how to tell the user it isn't. */
  runtimeConnection: {
    connected(): boolean;
    subscribe(listener: () => void): () => void;
    explain(): void;
  };
  /** The command a harness compacts its context with
   *  (`core.harnessAdapters.compactCommand`). */
  compactCommand(harnessId: string): string | null;
}

export function createAgents({
  runtime,
  store,
  kv,
  openAgentTab,
  isOpen,
  runtimeConnection,
  compactCommand,
}: AgentsDeps): AgentsApi {
  const ensureRuntime = () => {
    if (runtimeConnection.connected()) return true;
    runtimeConnection.explain();
    return false;
  };
  const canStart = (harnessId: string) =>
    talksToMock({ id: harnessId }) || runtimeConnection.connected();

  /**
   * Trust granted in this run. The KV write is durable only after it
   * lands, but the start the user just confirmed must see the answer at
   * once.
   */
  const trustedThisRun = new Set<string>();

  const taskHandle = (taskId: string): AgentTaskHandle => {
    // A local reference (not `this.prompt`) so promptFromWidget below stays
    // correct even if a caller destructures the returned handle.
    const promptImpl: AgentTaskHandle["prompt"] = (text, options) => {
      // getOrReviveTask revives a restored session transparently — the
      // prompt rides the queue while session/load replays history.
      const task = runtime.getOrRevive(taskId);
      if (!task) {
        // Revival is waiting for the harness rows (startup): the prompt is
        // recorded now and joins the queue once the task is live.
        return (
          runtime.promptWhileReviving(taskId, text, options) ?? {
            turnId: newTurnId(),
            completed: Promise.resolve(NOT_STARTED),
          }
        );
      }
      return task.prompt(text, options);
    };

    const compactCommandOf = () => {
      const row = store.tasks.get(taskId);
      return row ? compactCommand(row.harnessId) : null;
    };

    const sendFromWidget = (
      text: string,
      widget: Parameters<AgentTaskHandle["promptFromWidget"]>[1],
      { contextParts: extraContextParts = [], ...directives }: PromptExtras,
    ): PromptHandle => {
      // A compaction is the session's, not the document's: its text is
      // what the summary should keep, with no widget context around it.
      if (directives.compact) return promptImpl(text, directives);
      if (widget.isDocEmpty) {
        // The one deliberately-embedded exception: the agent can't
        // discover "this doc is empty" by reading a resource it doesn't
        // know to ask for, so this stays inline in the prompt text. The
        // widget_respond directive rides along too — this branch carries
        // no widget-context resource_link, so the widget-keyed steering in
        // serverInstructions() (mcp-server.ts) never fires for it. Mention
        // parts (file:// links) still ride along; the steering keys on the
        // widget-context URI scheme, not resource_link presence.
        const framing = `${widget.path} is currently empty. Author directly into it — do not just describe what you would write. When finished, deliver a brief confirmation (or any issues) via the \`widget_respond\` tool, not as plain chat text.\n\n`;
        return promptImpl(framing + text, {
          ...directives,
          ...(extraContextParts.length ? { contextParts: extraContextParts } : {}),
        });
      }
      const uri = encodeWidgetContextUri({
        blobId: widget.blobId,
        path: widget.path,
        pos: widget.pos,
        ...(widget.reference
          ? {
              selectedRange: {
                from: widget.reference.from,
                to: widget.reference.to,
              },
            }
          : {}),
      });
      // The referenced passage leads the prompt as a markdown blockquote —
      // visible to the agent AND rendered as a quote in the chat transcript
      // (the second deliberately-embedded exception, like the empty-doc
      // framing above: the quote IS part of what the user said).
      const quoted = widget.reference
        ? `${widget.reference.text
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n")}\n\n${text}`
        : text;
      return promptImpl(quoted, {
        ...directives,
        contextParts: [
          { kind: "resource_link", path: uri },
          ...extraContextParts,
        ],
      });
    };

    return {
      taskId,
      prompt: promptImpl,
      steerOrPrompt(text, options) {
        // A task still reviving has no turn running to steer into.
        return runtime.steerOrPrompt(taskId, text, options) ?? promptImpl(text, options);
      },
      promptFromWidget: (text, widget, extras = {}) =>
        sendFromWidget(text, widget, extras),
      compact() {
        const command = compactCommandOf();
        if (!command) return { error: "this harness can't compact" };
        return promptImpl("", { compact: true });
      },
      removeQueuedPrompt(turnId) {
        runtime.removeQueuedPrompt(taskId, turnId);
      },
      retryTurn: (turnId) => runtime.retryTurn(taskId, turnId),
      async isReachable() {
        const live = () => {
          const task = runtime.task(taskId);
          return task !== undefined && !task.exited;
        };
        if (live()) return true;
        await runtime.whenReconciled();
        if (live()) return true;
        const row = store.tasks.get(taskId);
        // Exactly the runtime's revive precondition: anything else — no row at
        // all, a row already demoted to "unavailable", or one with no session
        // to resume — is a task no prompt can reach.
        return row !== undefined && isRevivable(row);
      },
      async cancel() {
        const task = runtime.task(taskId);
        if (!task) return { ok: false, error: "agent task is not started" };
        await task.cancel();
        return { ok: true };
      },
      cancelTurnAndForget: () => runtime.cancelTurnAndForget(taskId),
      revive() {
        runtime.revive(taskId);
      },
      refresh: () => runtime.refresh(taskId),
      delete: () => runtime.delete(taskId),
      open() {
        openAgentTab(taskId);
      },
      get: () => store.tasks.get(taskId),
      rename: (title) => runtime.rename(taskId, title),
      respondPermission(requestId, response) {
        const task = runtime.task(taskId);
        if (!task) {
          return { ok: false, error: "agent task is not started" };
        }
        task.respondPermission(requestId, response);
        return { ok: true };
      },
      autoApprove: () => runtime.autoApprove(taskId),
      async authenticate(methodId) {
        const task = runtime.task(taskId);
        if (!task) return { ok: false, error: "agent task is not started" };
        return task.authenticate(methodId);
      },
      logIn: () => runtime.logIn(taskId),
      retryAfterAuth: () => runtime.retryAfterSignIn(taskId),
      setConfigOption(optionId, value) {
        return runtime.setConfigOption(taskId, optionId, value);
      },
    };
  };

  const turnHandle = (turnId: string): AgentTurnHandle => ({
    turnId,
    get: () => store.turns.get(turnId),
  });

  const workspaceHandle = (workspacePath: string): AgentWorkspaceHandle => {
    const key = trustKey(workspacePath);
    const isTrusted = () =>
      trustedThisRun.has(key) ||
      kv.collection(AGENT_KV_NAMESPACE).get(key)?.value === true;
    return {
      workspacePath,
      async start(harness) {
        if (!canStart(harness.id)) {
          runtimeConnection.explain();
          return { status: "no-runtime" };
        }
        // A cold start may click before the answers load; reading then would
        // ask again about a workspace the user already trusted. Once loaded
        // (boot preloads them) nothing waits.
        const answers = kv.collection(AGENT_KV_NAMESPACE);
        if (!answers.isReady()) {
          await answers.preload();
          // Closing the workspace meanwhile disposed its agents; a task
          // started now would outlive it.
          if (!isOpen(workspacePath)) {
            return { status: "closed" };
          }
        }
        if (!isTrusted()) return { status: "needs-trust" };
        const { taskId, started } = runtime.start(workspacePath, harness);
        // The tab opens on the "starting" row rather than sitting on the
        // multi-second spawn and handshake.
        openAgentTab(taskId);
        started.catch((error) => {
          console.error("Failed to start agent task:", error);
        });
        return { status: "started", taskId };
      },
      isTrusted,
      trust() {
        trustedThisRun.add(key);
        void kv.write(AGENT_KV_NAMESPACE, key, true);
      },
      startTask: (harness) => runtime.start(workspacePath, harness),
      async createTask(harness) {
        // Programmatic callers (subagent pattern) prompt right after — wait
        // for the session to be ready, unlike the UI which opens the tab on
        // the "starting" row.
        const { taskId, started } = runtime.start(workspacePath, harness);
        await started;
        return taskHandle(taskId);
      },
      liveTaskIds: () =>
        (runtime.manager(workspacePath)?.listTasks() ?? []).map(
          (task) => task.taskId,
        ),
    };
  };

  return {
    task: taskHandle,
    turn: turnHandle,
    workspace: workspaceHandle,
    ensureRuntime,
    canStart,
    onCanStartChange: (listener) => runtimeConnection.subscribe(listener),
    whenReconciled: () => runtime.whenReconciled(),
    disposeWorkspace: (workspacePath) =>
      runtime.disposeWorkspace(workspacePath),
    disposeAll: () => runtime.disposeAll(),
  };
}

/**
 * The inverse of promptFromWidget's quote prepend, kept beside it: a prompt
 * sent from a summoned-over-selection widget opens with a markdown
 * blockquote of the referenced passage. The quote is part of what the agent
 * receives, but not part of what the user "said" — consumers that present
 * the prompt back (the chat bubble, the session name derived from the first
 * prompt) split it off with this. Only a LEADING quote is the convention;
 * quotes mid-prompt are the user's own text.
 */
export function splitLeadingQuote(text: string): {
  quote: string | null;
  rest: string;
} {
  const lines = text.split("\n");
  let end = 0;
  while (end < lines.length && /^> ?/.test(lines[end])) end++;
  if (end === 0) return { quote: null, rest: text };
  const quote = lines
    .slice(0, end)
    .map((line) => line.replace(/^> ?/, ""))
    .join("\n");
  const rest = lines.slice(end).join("\n").replace(/^\n+/, "");
  return { quote, rest };
}
