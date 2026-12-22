import type { PromptWidget } from "@notefig/widgets";
import "./agent-events";
import type { EditorsApi } from "@/modules/editors";
import type { CoreHookMap, Hooks } from "@notefig/core";
import type { WorkspaceFiles } from "@/modules/files";
import type { WorkspaceSync } from "@/modules/sync";
import type { DocumentsApi } from "@/modules/documents";
import type { LayoutApi } from "@/modules/layout";
import {
  newTaskId,
  newTurnId,
  newEventId,
  composePrompt,
  type ContentBlock,
  type HarnessDefinition,
  type McpServer,
  type PromptConfigChange,
  type PromptExtras,
  type RequestPermissionResponse,
  type SessionNotification,
  type RequestPermissionRequest,
  type ToolCallUpdate,
  type TurnOutcome,
  type AvailableCommand,
  type SessionConfigSelect,
  type PromptResponse,
  type SessionUsage,
  type AgentTaskCompaction,
  addTurn,
  emptySummary,
} from "@notefig/shared/agent";
import type {
  FileSystemSurface,
  IPlatformAdapter,
} from "@/adapters/platform-adapter.interface";
import { resolveWorkspacePath } from "@/utils/fs";
import { path as pathutil, workspaceKey } from "@/utils/path";
import { APP_DIR_NAME } from "@/utils/app-dir";
import type { KvApi } from "@/modules/kv";
import {
  callsAppTool,
  needsSignIn,
  placeCommands,
  toolCallTitle,
  type HarnessAdapter,
  type HarnessCatalog,
  type HarnessAdaptersApi,
  type HarnessInvokeContext,
  type HarnessSpawnPrep,
  type UsageUpdate,
  type CompactionSignal,
} from "@/modules/harness-adapters";
import { MarkdownJoiner } from "@/lib/markdown-joiner-transform";
import { PermissionBroker } from "./permission-broker";
import {
  AgentTransportError,
  NotefigAcpClient,
  attachMcpEndpoint,
  createMcpRequestHandler,
  withWorkspaceContainment,
  type AgentTransport,
  type McpEndpoint,
  type ToolServices,
} from "@notefig/agent";
import { toolRegistry, getTool } from "./tools";
import { serverInstructions } from "./mcp-instructions";
import { pickSessionMark } from "./session-color";
import { buildWidgetContextPayload } from "./widget-context-resource";
import {
  contextFrom,
  isMainAgent,
  isSubagentChunk,
  normalizeTurnUsage,
} from "./turn-usage";
import { limitsFrom } from "./usage-limits";
import { settingChoices } from "./session-config";
import i18n from "@/utils/intl";
import { captureEvent } from "@/telemetry/telemetry";
import {
  isRevivable,
  ReplayStage,
  type AgentEntryWriter,
  type AgentStore,
  type AgentTaskRow,
  type AgentTaskStatus,
  type AgentTurn,
  type AgentTurnStatus,
} from "./agent-collections";
import { createMockAgentTransport, createMockMcpEndpoint } from "./mock-harness";
import { MOCK_HARNESS_OFFERED, talksToMock } from "./mock-mode";
import type { HarnessesApi } from "./harnesses";
import { exportEnv } from "./harness-discovery";
import { splitLeadingQuote, type AgentsApi } from "./agents";
import { acpCompactionSignal, commandsToRun } from "./compaction";

/** KV namespace for agent state (sessionId per task, workspace trust flag). */
const AGENT_KV_NAMESPACE = "agent";

/** What the agent runtime is built from — handed in by the agents module,
 *  or by a test. */
export interface AgentRuntimeDeps {
  store: AgentStore;
  kv: Pick<KvApi, "collection">;
  proc: Pick<
    IPlatformAdapter["proc"],
    "createMcpEndpoint" | "createAgentTransport" | "runShellCommand"
  >;
  fs: Pick<FileSystemSurface, "readFiles" | "writeFiles" | "moveFile" | "getMetadata">;
  /** What a task's tools get for its workspace. Read when a tool asks —
   *  the workspace is open while its tasks run. */
  services(workspacePath: string): ToolServices;
  /** The facade tools reach (ToolContext.agents). */
  agents(): AgentsApi;
  /** Where turn and tool-call moments are announced (core's hook bus). */
  hooks: Pick<Hooks, "emit">;
  /** What each harness does differently (`core.harnessAdapters`). */
  harnessAdapters: Pick<HarnessAdaptersApi, "adapterFor">;
  /** Each harness as configured (`core.harnesses`): how a restored session
   *  is spawned again. */
  harnesses: Pick<HarnessesApi, "harness" | "ready" | "isReady">;
}

/**
 * Deadline for each step of session establishment (initialize,
 * session/new, session/load incl. history replay). Adapters normally
 * finish in single-digit seconds; an adapter that goes silent (observed
 * in the wild: alive but never answering initialize) must land the task
 * on a visible error instead of an eternal "starting".
 */
const STARTUP_STEP_TIMEOUT_MS = 60_000;

/**
 * After a stop, how long the next queued prompt waits for the harness to
 * answer the stopped one (MET-319). A harness answers a cancel once the
 * stopped turn's last updates are out:
 * - it answers within this: the next prompt goes the moment it does, and
 *   none of the stopped turn's output lands in the next turn;
 * - it never answers (it hung on the turn): the next prompt goes once this
 *   is up, and anything the stopped turn sends after that lands in the
 *   turn then running.
 */
const CANCEL_GRACE_MS = 3_000;

/** How long a sign-in may wait on the browser before it is given up. */
const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** Typed so the start() catch classifies timeouts by instanceof, not by
 *  matching its own message string. */
class StartupTimeoutError extends Error {
  constructor(step: string) {
    super(`agent startup timed out (${step})`);
    this.name = "StartupTimeoutError";
  }
}

/** Internal control flow: disposal owns teardown and is a successful end to
 * startup, not a task failure to surface or persist. */
class TaskDisposedDuringStartError extends Error {}

function withStartupTimeout<T>(
  promise: Promise<T>,
  step: string,
  timeoutMs = STARTUP_STEP_TIMEOUT_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new StartupTimeoutError(step)),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * A contiguous streamed run coalescing into one transcript entry. Both
 * assistant text and thoughts stream chunk-by-chunk (OpenCode emits
 * `agent_thought_chunk` per token — 60+ per thought), so per-chunk entries
 * would flood the transcript. A turn has at most one run open at a time;
 * a chunk of the other kind, a tool call, or a plan closes it, keeping
 * entry order chronological.
 */
type StreamRun = {
  kind: "assistant" | "thought";
  entryId: string;
  text: string;
  /** The ACP message the run's chunks belong to, when the harness says
   *  (`messageId`): a chunk of another message opens a run of its own. */
  messageId?: string;
};

/** In-flight turn bookkeeping (chunk coalescing into transcript entries). */
type TurnState = {
  turnId: string;
  /** Re-chunks streamed assistant markdown at safe render boundaries. */
  joiner: MarkdownJoiner;
  /** The currently-open streamed run, or null (next chunk opens one). */
  run: StreamRun | null;
  /**
   * The turn's plan entry, once a `plan` update has arrived. ACP: "the
   * client replaces the entire plan with each update" — so later plan
   * updates in the same turn mutate this entry in place (Claude Code's
   * TodoWrite and Devin's task list re-send the full list on every change;
   * one card per update stacked stale, contradictory snapshots).
   */
  planEntryId: string | null;
  /** The user prompt that started this turn (checkpoint commit message). */
  userText: string;
  /** What the turn was sent with — kept if it fails, for its retry. Absent
   *  on a session/load replay, which sent nothing. */
  prompt?: QueuedPrompt;
  /**
   * Where this turn's entries land: the collections for live turns
   * (liveEntryWriter), a ReplayStage for a session/load replay. The target
   * rides the turn so the streaming pipeline never branches on task mode.
   */
  entries: AgentEntryWriter;
  /** Fired by `finishTurn`: the turn is settled, whether or not the harness
   *  has answered its prompt. Absent on a replay, which sends none. */
  settled?: ReleaseSignal;
};

type SessionUpdate = SessionNotification["update"];

/** A promise that resolves null when `release` is called. */
type ReleaseSignal = { release: () => void; released: Promise<null> };

function releaseSignal(): ReleaseSignal {
  let release!: () => void;
  const released = new Promise<null>((resolve) => {
    release = () => resolve(null);
  });
  return { release, released };
}

/** Wait for `promise` to settle, either way, but no longer than `ms`. */
function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.then(
      () => {},
      () => {},
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function isToolCallUpdate(
  update: SessionUpdate,
): update is Extract<
  SessionUpdate,
  { sessionUpdate: "tool_call" | "tool_call_update" }
> {
  return (
    update.sessionUpdate === "tool_call" ||
    update.sessionUpdate === "tool_call_update"
  );
}

/** Session-setting notifications (MET-81) — task-row state, never entries. */
function isSessionConfigUpdate(update: SessionUpdate): boolean {
  return (
    update.sessionUpdate === "current_mode_update" ||
    update.sessionUpdate === "config_option_update"
  );
}

/** The harness adapter's invoke hook, as a task and a catalog probe both
 *  run it before spawning: the env and session params its dialect needs. */
function invokeHarness(
  adapter: Pick<HarnessAdapter, "onInvoke">,
  context: Omit<HarnessInvokeContext, "joinPath" | "appDir">,
): Promise<HarnessSpawnPrep> {
  return adapter.onInvoke({
    ...context,
    joinPath: (...parts) => pathutil.join(...parts),
    // The app dir is the app's own; the harness apparatus holds no copy.
    appDir: APP_DIR_NAME,
  });
}

function emptySessionUsage(): SessionUsage {
  return { ...emptySummary(), context: null };
}

/** The session's current model, from its model config option (the same
 *  option the composer's session config bar shows). */
function currentModel(options: SessionConfigSelect[] | undefined): string | null {
  const value = options?.find((option) => option.category === "model")?.currentValue;
  return typeof value === "string" ? value : null;
}

export function contentBlockText(content: ContentBlock): string {
  return content.type === "text" ? content.text : "";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Some app tools (workspace_read_document, document_read_range, …)
 * don't get `locations` from the adapter the way native tool calls
 * sometimes do (confirmed absent on every MCP tool_call in
 * docs/architecture/spikes/v2-mcp-passthrough-spike.md). Derive the same
 * shape from the tool's own `path` input so these still show up in
 * file-presence affordances (Stage 3) the same as native ones. Agents send
 * workspace-relative paths (the tool schemas ask for them) while presence
 * and jump affordances key on absolute editor paths — resolve here.
 */
function deriveToolLocations(
  rawInput: unknown,
  workspacePath: string,
): Array<{ path: string }> | undefined {
  if (!isPlainObject(rawInput) || typeof rawInput.path !== "string")
    return undefined;
  const resolved = resolveWorkspacePath(workspacePath, rawInput.path);
  return [{ path: resolved.ok ? resolved.absolute : rawInput.path }];
}

/**
 * Extract a message from anything thrown. The ACP library rejects with a plain
 * JSON-RPC `{ code, message }` object (not an Error), so `String(error)` would
 * yield "[object Object]" and lose the reason — including the auth signal.
 */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}


/** Whether a prompt carries what only the start of a turn can apply: a
 *  setting to switch, an approval, a command or a compaction. */
function startsATurn({ config, approval, commands, compact }: PromptExtras): boolean {
  return Boolean(config?.length || approval || commands?.length || compact);
}

type PromptOptions = PromptExtras & {
  /** Enqueue ahead of already-queued prompts (held-prompt retry). */
  front?: boolean;
  /** A retry: the harness may hold the failed attempt already. */
  resent?: boolean;
};

/** A prompt waiting for its turn, with everything it was sent with. */
type QueuedPrompt = PromptExtras & { turnId: string; text: string; resent?: boolean };

/** A prompt sent while its task waited to revive: recorded, not queued. */
type HeldPrompt = {
  turnId: string;
  text: string;
  options?: PromptOptions;
  resolve: (outcome: TurnOutcome) => void;
};

type WaitingRevival = {
  revival: { started: Promise<void> };
  workspaceKey: string;
  off: boolean;
  prompts: HeldPrompt[];
  /** The turn a sign-in interrupted, run again ahead of `prompts`. */
  retry?: QueuedPrompt;
};

/**
 * Put a settled turn back in the queue, under its own rows: the turn row
 * goes back to "queued" (its error cleared, so no "Turn failed" banner
 * stays) and its user entry stays where it is — no second copy. Whatever
 * recorded the turn as ended reopens it (`agent:turn-requeued`).
 */
function reopenTurn(
  store: AgentStore,
  hooks: Pick<Hooks, "emit">,
  taskId: string,
  turnId: string,
): void {
  if (!store.turns.get(turnId)) return;
  store.turns.update(turnId, (draft) => {
    draft.status = "queued";
    draft.error = undefined;
    draft.stopReason = undefined;
  });
  hooks.emit("agent:turn-requeued", { taskId, turnId });
}

/** Queued prompts are transcript state: entry + turn row exist from the
 *  moment of send, and runTurn promotes (not re-inserts) them. */
function recordQueuedTurn(
  store: AgentStore,
  {
    taskId,
    sessionId,
    turnId,
    text,
  }: { taskId: string; sessionId: string | null; turnId: string; text: string },
): void {
  const now = Date.now();
  const task = store.tasks.get(taskId);
  // The prompt's place in the session's count (MET-284): what lets a widget
  // say how many prompts came after its own.
  const ordinal = task ? (task.promptCount ?? 0) + 1 : undefined;
  store.entries.insert({
    id: newEventId(),
    taskId,
    turnId,
    type: "user",
    text,
    createdAt: now,
  });
  store.turns.insert({
    turnId,
    taskId,
    sessionId: sessionId ?? "",
    status: "queued",
    startedAt: now,
    ...(ordinal ? { ordinal } : {}),
  });
  // Enqueue is activity even when it doesn't change status (queueing onto
  // a busy task) — bump so the session list orders by last touch.
  if (task) {
    store.tasks.update(taskId, (draft) => {
      draft.updatedAt = now;
      draft.promptCount = ordinal;
    });
  }
}

/**
 * A task is the unit of parallel agent work ("rewrite chapter 3" and
 * "fact-check pricing" run concurrently in one workspace). Each AgentTask
 * owns one transport + one ACP connection + one session + its own
 * PermissionBroker and turn state; on desktop procId = taskId, on web the
 * worker maps taskId → child process. Process-per-task: adapters'
 * multi-session support is unproven, and processes give free crash
 * isolation and trivially correct cancellation.
 *
 * The app never holds an AgentTask directly — it drives tasks through the
 * free functions below (startAgentTask/promptAgentTask/…) and reads all state
 * through the agent collections.
 */
/** A session's title before its first prompt names it. */
const UNNAMED_TITLE = "New task";

export class AgentTask {
  readonly permissionBroker: PermissionBroker;

  private client: NotefigAcpClient | null = null;
  private transport: AgentTransport | null = null;
  private sessionId: string | null = null;

  /**
   * The cwd the agent process runs in. Equals workspacePath on desktop; on a
   * remote worker it's the worker's real folder (transport.agentCwd), since
   * ACP validates cwd on the machine the agent runs on, not this browser.
   */
  private get agentCwd(): string {
    return this.transport?.agentCwd ?? this.workspacePath;
  }
  /**
   * Pre-insert cache only: seeds the row in upsertTaskRow and answers reads
   * before the row exists. Once it does, the row is the source of truth —
   * read through `currentStatus`, write through `setStatus` (the one place
   * allowed to touch either, and a no-op after dispose: dispose owns
   * terminal state — demote/purge decide what the row says).
   */
  private status: AgentTaskStatus = "starting";

  private currentTurn: TurnState | null = null;
  /**
   * toolCallId → event row id. Task-level (not per-turn) so a late
   * tool_call_update — one that arrives at or after the turn boundary — still
   * finds its row and flips the card to its final status instead of getting
   * stuck at pending/in_progress.
   */
  private readonly toolEventIds = new Map<string, string>();
  /** compactionId → its divider's event row id: a harness may send a
   *  compaction's terminal update more than once (Claude re-sends
   *  `completed` with its token counts), and ACP reads a repeat as a patch
   *  of the same compaction, so it lands on the same line. */
  private readonly compactionEventIds = new Map<string, string>();
  /**
   * FIFO prompt queue. Prompts arriving while a turn runs stack in send
   * order and run one per turn — nothing is displaced or dropped. Behind a
   * stopped turn they wait for its answer, `CANCEL_GRACE_MS` at most. Queued
   * prompts are transcript state, not private task state: `prompt()` inserts
   * their user entry + a `"queued"` turn row immediately, and `runTurn`
   * promotes those rows to `"running"` when the queue reaches them.
   */
  private readonly pendingPrompts: QueuedPrompt[] = [];
  /** turnId → resolver for that turn's prompt-handle `completed` promise. */
  private readonly turnResolvers = new Map<
    string,
    (outcome: TurnOutcome) => void
  >();
  /** True while `drainQueue`'s loop is actively running (reentrancy guard). */
  private draining = false;
  /** What each of this runtime's failed turns was sent with, by turn — what
   *  its retry sends again, extras (context parts, commands) and all. */
  private readonly failedPrompts = new Map<string, QueuedPrompt>();
  /** The agent's process ended under the task (not by its dispose): the
   *  connection is gone, and only a restart reaches the session again. */
  private exitedValue = false;
  /** A retry queued while the drain was ending on the failure it retries:
   *  the drain runs again once it has (`drainQueue`). */
  private drainAgain = false;
  /** The harness answered this task's session/load with an error: it has
   *  no such session. */
  private loadRejected = false;
  /** "How to sign in" hint, surfaced only when an auth error actually occurs. */
  private authHintValue?: string;
  /**
   * The prompt an auth block interrupted; retried after sign-in. Holds the
   * original turnId so the retry re-queues the existing transcript rows
   * instead of inserting a duplicate user entry + turn.
   */
  private heldPrompt?: QueuedPrompt;
  /** The sign-in under way (`logIn`). */
  private loggingIn?: Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * While auth-blocked, new prompts queue without starting a drain — running
   * them would just fail the same way and displace the held prompt. Cleared
   * by authenticate()/retryHeldPrompt(), which restart the drain.
   */
  private authBlocked = false;
  /** True once start() has been called — distinguishes "spawn in flight"
   *  (prompts queue) from "never started" (prompts error immediately). */
  private startCalled = false;
  /** Per-harness signed-in KV mark, written once per task on first success. */
  private signedInMarked = false;
  private disposed = false;
  private readonly unsubscribers: Array<() => void> = [];
  /** Stage 3.5: this task's app-tools MCP endpoint; torn down in dispose(). */
  private mcpEndpoint: McpEndpoint | null = null;
  /** What this harness's adapter settled at invoke time (spawn env applied,
   *  wire pass-through pending); null until the task starts. */
  private spawnPrep: HarnessSpawnPrep | null = null;
  /** The latest main-agent `usage_update` this runtime has seen; per
   *  process, like the instance — a revival starts a fresh AgentTask. */
  private lastUsageUpdate: UsageUpdate | null = null;
  /** Every `usage_update` since the running turn began, subagents' included:
   *  a harness that reports per request (Devin) is summed from these. */
  private turnUsageUpdates: UsageUpdate[] = [];
  /** The harness's running cost at the last settled turn; null until the
   *  first one, when the task row's saved total stands in. */
  private costBaseline: number | null = null;
  /** The last account limits announced, so an unchanged report is quiet. */
  private lastLimitsKey: string | null = null;

  private readonly store: AgentStore;
  /** Everything this task's harness does differently from another. */
  private readonly adapter: HarnessAdapter;

  constructor(
    private readonly deps: AgentRuntimeDeps,
    readonly taskId: string,
    readonly workspacePath: string,
    readonly harness: HarnessDefinition,
    /** Set when spawned by another task (subagent pattern, opencode-style) */
    readonly parentTaskId?: string,
  ) {
    this.store = deps.store;
    this.adapter = deps.harnessAdapters.adapterFor(harness);
    this.permissionBroker = new PermissionBroker(
      taskId,
      deps.store.permissionRequests,
    );
  }

  /**
   * Spawn transport + connect ACP + create the session. Takes a transport
   * *factory* rather than a transport: the app-tools MCP channel must be
   * live before the harness process spawns, because the harness adapter's
   * invoke hook may need the endpoint's address in the spawn env or in a
   * file on disk, not only on the wire in `session/new.mcpServers`.
   */
  async start(
    createTransport: (spec: {
      extraEnv: Record<string, string>;
    }) => AgentTransport,
    options?: {
      /**
       * Revival (MET-54): resume this harness-stored session via ACP
       * `session/load` instead of creating a new one. History replays into
       * the transcript before the task goes idle; a failed load lands the
       * row on "unavailable" (the harness no longer has the session).
       */
      resumeSessionId?: string;
      /** A load the harness rejects starts a new session instead, on the
       *  settings the row shows: a session whose only turn failed on
       *  sign-in was never saved (MET-304). */
      orNew?: boolean;
      /** The runtime this one replaces, closing: the same taskId names
       *  both to the platform (a process, an MCP listener), so nothing of
       *  this one starts until that one is gone. Prompts queue meanwhile. */
      after?: Promise<unknown>;
    },
  ): Promise<void> {
    this.startCalled = true;
    this.upsertTaskRow();

    try {
      await options?.after?.catch(() => {});
      this.assertNotDisposed();
      // MCP channel first — the harness spawn may need its address. Same
      // construct-then-start pattern as the ACP transport below:
      // createMcpEndpoint is a dumb sync constructor, we call start()
      // ourselves, and mcpServer only exists on the instance afterward.
      // The constant first: a release build folds the branch, and the mock
      // with it, away.
      const mcpEndpoint = MOCK_HARNESS_OFFERED && talksToMock(this.harness)
        ? createMockMcpEndpoint({ taskId: this.taskId })
        : this.deps.proc.createMcpEndpoint({ taskId: this.taskId });
      this.mcpEndpoint = mcpEndpoint;
      await mcpEndpoint.start();
      // Delete/workspace close can land while any startup step is awaiting.
      // dispose() closes everything constructed so far; do not advance into
      // the next step afterward (most importantly, never spawn a process for
      // a task whose row the user has already deleted).
      this.assertNotDisposed();
      const services = this.deps.services(this.workspacePath);
      this.unsubscribers.push(
        attachMcpEndpoint(
          mcpEndpoint,
          createMcpRequestHandler({
            ctx: {
              workspacePath: this.workspacePath,
              taskId: this.taskId,
              agents: this.deps.agents(),
              services,
            },
            permissionBroker: this.permissionBroker,
            tools: { list: () => toolRegistry, get: getTool },
            translate: (key) => i18n.t(key),
            instructions: serverInstructions,
            buildWidgetContextPayload: (workspacePath, ref) =>
              buildWidgetContextPayload(services, workspacePath, ref),
            onUnsupportedProtocolVersion: (requested) =>
              captureEvent("agent_protocol_version_unsupported", {
                protocol: "mcp",
                harness: this.harness.id,
                version: requested ?? "(missing)",
              }),
          }),
        ),
      );

      // The harness's own invoke hook runs here: whatever its dialect needs
      // in place before the process exists (a config file on disk, env to
      // inject) happens inside the adapter — this code reads none of it.
      const prep = await invokeHarness(this.adapter, {
        workspacePath: this.workspacePath,
        harnessEnv: this.harness.env,
        // Always, not only while the workspace syncs: sync can be turned on
        // (or someone can arrive) mid-session, and the gate answers at once
        // while nobody else is here.
        gateWrites: true,
        mcpServer: mcpEndpoint.mcpServer,
        writeFiles: (files) => this.deps.fs.writeFiles(files),
        warn: (label, detail) => this.warn(label, detail),
      });
      this.assertNotDisposed();
      this.spawnPrep = prep;

      const transport = createTransport({ extraEnv: prep.env });
      this.transport = transport;
      this.unsubscribers.push(
        transport.onClose((error) => this.handleTransportClose(error)),
      );
      // Adapter stderr — console-only for now (observability lives on the
      // transcript collections; the raw-frame diagnostics stream was removed).
      if (transport.onDiagnostic) {
        this.unsubscribers.push(
          transport.onDiagnostic((line) => this.warn("stderr", line)),
        );
      }

      this.client = this.createClient(transport);

      // Bring the transport live before any ACP traffic; spawn failure
      // surfaces here as an AgentTransportError and marks the task errored.
      await transport.start();
      this.assertNotDisposed();
      await withStartupTimeout(this.client.connect(), "initialize");
      this.assertNotDisposed();
      // Note: we do NOT surface authHint here — the adapter always advertises
      // authMethods regardless of login (see the auth spike), so the hint only
      // becomes meaningful when a prompt actually fails with "auth required".
      await this.establishSession(this.client, options?.resumeSessionId, options?.orNew);
      this.assertNotDisposed();
      // The sessionId rides the task row — it's what agent-persistence.ts
      // persists and what revival needs back (the old `session:<taskId>` KV
      // side-key is retired; stale keys are inert).
      this.persistSessionId();
      this.setStatus("idle");
      // Prompts that arrived during the spawn/handshake (or replay) queued
      // instead of erroring — run them now.
      this.drainPromptsAfterStart();
    } catch (error) {
      if (this.isDisposedStartupError(error)) return;
      const message = errorMessage(error);
      this.warn("start failed", message);
      // A REJECTED session/load means the harness no longer has the
      // session — a distinct, deletable end state. Anything else — a
      // timeout, a spawn or connection that failed before the harness was
      // asked (the web with no machine) — leaves the session as it was: a
      // plain error, which the next prompt revives. A task
      // disposed mid-start (workspace close; StrictMode's remount cycle
      // when the chat tab auto-revives at boot) fails here LATE — setStatus
      // no-ops once disposed, so the demoted "restored" row is never
      // stomped, and dispose already settled the queued prompts (the
      // splice below is empty).
      this.setStatus(this.loadRejected ? "unavailable" : "error");
      for (const queued of this.pendingPrompts.splice(0)) {
        this.failedPrompts.set(queued.turnId, queued);
        this.settleQueuedTurn(queued.turnId, { status: "error", error: message });
      }
      if (!this.disposed) {
        // An errored task has no reason to keep its process: a timed-out or
        // half-connected adapter would otherwise idle until workspace close
        // (dispose handles its own teardown, hence the guard).
        void this.transport?.close().catch(() => {});
        void this.mcpEndpoint?.close().catch(() => {});
      }
      throw error instanceof AgentTransportError ? error : new Error(message);
    }
  }

  /** A permission request for a write the harness makes itself, to units
   *  someone else is editing: refused before anyone is asked. A write the
   *  tool would fail anyway (an old string that isn't there) is the
   *  tool's to fail. */
  private async refusesWrite(rawInput: unknown): Promise<boolean> {
    const write = this.adapter.pendingWrite?.(rawInput);
    if (!write) return false;
    const resolved = resolveWorkspacePath(this.workspacePath, write.path);
    if (!resolved.ok) return false;
    try {
      const refusal = await this.deps.services(this.workspacePath).sync.claimWrite(resolved.absolute, write.text);
      if (refusal) this.warn("write refused", refusal);
      return refusal !== null;
    } catch (error) {
      // What can't be checked isn't let through.
      this.warn("write refused: couldn't check it against sync's claims", errorMessage(error));
      return true;
    }
  }

  /**
   * A permission request granted without asking: the session was told to
   * (`@permissions:auto`, kept on its row until `@permissions:ask`); a call to one of the
   * app's own tools, which ask the user themselves where it matters
   * (`requiresPermission`); or a write the harness is only made to ask
   * about so sync can check it — inside the project, and not refused
   * (`refusesWrite` ran first). Every other request the harness makes
   * reaches the user.
   */
  private grantsOnItsOwn(call: RequestPermissionRequest["toolCall"]): boolean {
    if (this.store.tasks.get(this.taskId)?.autoApprove) return true;
    if (callsAppTool(this.adapter, call)) return true;
    const write = this.adapter.pendingWrite?.(call.rawInput);
    return !!write && resolveWorkspacePath(this.workspacePath, write.path).ok;
  }

  private createClient(transport: AgentTransport): NotefigAcpClient {
    return new NotefigAcpClient({
      taskId: this.taskId,
      transport,
      permissionBroker: this.permissionBroker,
      refusePermission: (request) => this.refusesWrite(request.toolCall.rawInput),
      autoGrant: (request) => this.grantsOnItsOwn(request.toolCall),
      clientMeta: this.adapter.clientMeta,
      // A subagent's own reasoning and replies (Devin streams them, tagged,
      // once told the client supports subagents) aren't the session agent's
      // words; its result reaches the transcript through the tool call.
      onSessionUpdate: (notification) => {
        if (!isSubagentChunk(this.adapter, notification.update)) {
          this.handleSessionUpdate(notification);
        }
      },
      // A harness that reports compaction its own way (Devin) does so in
      // notifications of its own, which its adapter reads.
      onExtNotification: (method, params) => {
        const signal = this.adapter.compaction?.fromNotification?.(method, params);
        if (signal) this.handleCompaction(signal);
      },
      // Containment in front of the write path, not inside it: a
      // harness-supplied path is input from a process we do not control,
      // and `writeWorkspaceTextFile` only asserts absoluteness. Without
      // this wrapper `fs/write_text_file` with any absolute path reaches
      // the disk. The wrapper also resolves relative paths, so the inner
      // pair still always receives the absolute path it requires.
      fs: withWorkspaceContainment(
        {
          readTextFile: (path, options) =>
            this.deps
              .services(this.workspacePath)
              .documents.read(path, options),
          writeTextFile: async (path, content) => {
            const services = this.deps.services(this.workspacePath);
            const refusal = await services.sync.claimWrite(path, () => content);
            if (refusal) throw new Error(refusal);
            await services.documents.write(path, content, { source: "agent" });
          },
        },
        { workspacePath: this.workspacePath, path: pathutil },
      ),
      onUnsupportedProtocolVersion: (negotiated) =>
        captureEvent("agent_protocol_version_unsupported", {
          protocol: "acp",
          harness: this.harness.id,
          version: String(negotiated),
        }),
      onSessionConfigChange: (_sessionId, options) =>
        this.writeConfigOptions(options),
    });
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new TaskDisposedDuringStartError();
  }

  private isDisposedStartupError(error: unknown): boolean {
    return this.disposed || error instanceof TaskDisposedDuringStartError;
  }

  private persistSessionId(): void {
    if (!this.store.tasks.get(this.taskId)) return;
    this.store.tasks.update(this.taskId, (draft) => {
      draft.sessionId = this.sessionId ?? undefined;
    });
  }

  private drainPromptsAfterStart(): void {
    if (this.pendingPrompts.length > 0 && !this.authBlocked) {
      void this.drainQueue();
    }
  }

  /** session/load for a revival, session/new otherwise; sets `sessionId`. */
  private async establishSession(
    client: NotefigAcpClient,
    resumeSessionId: string | undefined,
    orNew = false,
  ): Promise<void> {
    const mcpServers = this.currentMcpServers();
    const settings = this.store.tasks.get(this.taskId)?.configOptions;
    if (resumeSessionId) {
      try {
        await withStartupTimeout(
          this.resumeSession(resumeSessionId, mcpServers),
          "session/load",
        );
        return;
      } catch (error) {
        if (!orNew || !this.loadRejected) throw error;
        this.loadRejected = false;
        this.warn("session/load rejected; starting a new session", errorMessage(error));
      }
    }
    const session = await withStartupTimeout(
      client.newSession(
        this.agentCwd,
        mcpServers,
        this.spawnPrep?.sessionParams,
      ),
      "session/new",
    );
    this.sessionId = session.sessionId;
    // A session started over keeps what the user chose (a model).
    if (resumeSessionId && settings) {
      await this.switchSettings(settings.flatMap(({ category, currentValue }) =>
        category ? [{ category, value: currentValue }] : []));
    }
  }

  /**
   * The mcpServers list for session/new and session/load. Read off what
   * the harness adapter settled at invoke time rather than re-derived:
   * whether the wire carries the server is the adapter's decision too.
   */
  private currentMcpServers(): McpServer[] {
    return this.spawnPrep?.passThroughSessionNew && this.mcpEndpoint?.mcpServer
      ? [this.mcpEndpoint.mcpServer]
      : [];
  }

  /**
   * ACP `session/load` + replay capture. History replays as session/update
   * notifications BEFORE loadSession resolves (verified on both adapters,
   * MET-54 spike); a synthetic completed turn anchors them so the transcript
   * rebuilds through the normal handleSessionUpdate pipeline — including
   * replayed user messages (the `user_message_chunk` case). The turn writes
   * into a ReplayStage, not the collections: rows kept from this task's
   * previous life (workspace close → reopen) stay visible while history
   * streams, and the stage commits the replayed transcript in one
   * synchronous swap. A failed load drops the stage, so the old transcript
   * stays readable next to the "unavailable" verdict instead of vanishing.
   *
   * `closeFirst` is the manual-refresh variant (refreshFromHarness): ACP
   * `session/close` tears down the agent's in-memory session so the reload
   * rebuilds BOTH the transcript and the model's context from the merged
   * store (spike §4.5 — a repeat load alone re-syncs only the transcript).
   * Best-effort: an adapter without the method still gets the transcript
   * re-sync. The replay turn is set synchronously before the close, so the
   * whole close+load window reads as "a turn is in flight" — prompts queue
   * without kicking the drain into the half-torn session.
   */
  private async resumeSession(
    sessionId: string,
    mcpServers: McpServer[],
    options?: { closeFirst?: boolean },
  ): Promise<void> {
    if (!this.client) throw new Error("ACP client not connected");
    const stage: ReplayStage = this.store.replayStage();
    const turnId = newTurnId();
    const replayTurn: AgentTurn = {
      turnId,
      taskId: this.taskId,
      sessionId,
      status: "completed",
      stopReason: "replay",
      startedAt: Date.now(),
    };
    // The replay re-establishes tool-call coalescing from scratch — a stale
    // mapping would land a replayed toolCallId on a row the commit deletes.
    this.toolEventIds.clear();
    this.currentTurn = {
      turnId,
      joiner: new MarkdownJoiner(),
      run: null,
      planEntryId: null,
      userText: "",
      entries: stage,
    };
    try {
      if (options?.closeFirst) {
        await withStartupTimeout(
          this.client.closeSession(sessionId),
          "session/close",
        ).catch((error) => {
          this.warn(
            "session/close failed; transcript-only re-sync",
            errorMessage(error),
          );
        });
      }
      await this.client
        .loadSession(sessionId, this.agentCwd, mcpServers, this.spawnPrep?.sessionParams)
        .catch((error: unknown) => {
          this.loadRejected = true;
          throw error;
        });
      // The transport can die while the load is in flight —
      // handleTransportClose drops the staged turn and marks the task
      // errored. Committing the replay past that would hand the caller an
      // "idle" session backed by a dead transport, so abort instead.
      const turn = this.currentTurn;
      if (turn?.turnId !== turnId) {
        throw new Error("agent process ended during session/load");
      }
      this.sessionId = sessionId;
      this.closeRun(turn);
      // Replayed tool calls carry whatever status they streamed with; one
      // still pending/in_progress can't actually be running (this history
      // already happened), and the replay turn never passes through
      // finishTurn — resolve them here so nothing spins forever.
      this.resolveLingeringToolCalls(stage, turnId, "completed");
      // Prompts queued against this revival keep their rows: they aren't
      // part of the replayed history.
      stage.commit(
        replayTurn,
        new Set(this.pendingPrompts.map((p) => p.turnId)),
        new Set(this.pendingPrompts.filter((p) => p.resent).map((p) => p.turnId)),
      );
    } finally {
      this.currentTurn = null;
    }
  }

  /**
   * Send a user prompt. Enqueue always succeeds — this never throws. While a
   * turn runs the prompt queues FIFO, visible in the transcript as a
   * `"queued"` turn row; a task that never started or is disposed resolves
   * the handle as an error/cancelled value instead. The UI may ignore the
   * returned handle (fire-and-forget is lossless); tests and programmatic
   * callers await `completed`.
   */
  prompt(
    text: string,
    options?: PromptOptions,
  ): { turnId: string; completed: Promise<TurnOutcome> } {
    const turnId = newTurnId();
    recordQueuedTurn(this.store, {
      taskId: this.taskId,
      sessionId: this.sessionId,
      turnId,
      text,
    });
    return this.enqueuePrompt(turnId, text, options);
  }

  /**
   * Send a message the way the chat does: into the running turn when the
   * harness takes it there (ACP steering), and otherwise exactly as
   * `prompt` — a turn of its own, queued. A steered message is an ordinary
   * user entry of the running turn and counts as a prompt like any other;
   * the handle follows that turn. What only a turn's start can carry (a
   * setting, an approval, a command, a compaction) can't steer: a message
   * with one queues. Never lost, never sent twice: whatever the harness
   * doesn't take into the turn becomes a prompt of its own.
   */
  steerOrPrompt(
    text: string,
    options: PromptExtras = {},
  ): { turnId: string; completed: Promise<TurnOutcome> } {
    const turn = this.currentTurn;
    const { client, sessionId } = this;
    if (
      !turn?.settled ||
      !client?.steeringCapability ||
      !sessionId ||
      this.compacting() ||
      this.authBlocked ||
      startsATurn(options)
    ) {
      return this.prompt(text, options);
    }
    // The open run's message has no id to tell it from the reply's: close
    // it, so the reply opens an entry below the message. A named one stays
    // open, so the interrupted message's last chunks still land above.
    if (turn.run && !turn.run.messageId) this.closeRun(turn);
    const entryId = newEventId();
    turn.entries.insert({
      id: entryId,
      taskId: this.taskId,
      turnId: turn.turnId,
      type: "user",
      text,
    });
    const blocks = composePrompt({
      text,
      contextParts: options.contextParts,
      capabilities: { embeddedContext: client.embeddedContextCapability },
    });
    const completed = client
      .steer(sessionId, blocks)
      .catch((error: unknown) => {
        this.warn("steer failed", errorMessage(error));
        return "promptRequired" as const;
      })
      .then((outcome): Promise<TurnOutcome> => {
        if (outcome === "injected") {
          this.countPrompt();
          return this.outcomeOf(turn.turnId);
        }
        turn.entries.delete(entryId);
        return this.prompt(text, options).completed;
      });
    return { turnId: turn.turnId, completed };
  }

  /** One more prompt sent to the session, outside a turn of its own. */
  private countPrompt(): void {
    if (!this.store.tasks.get(this.taskId)) return;
    const now = Date.now();
    this.store.tasks.update(this.taskId, (draft) => {
      draft.updatedAt = now;
      draft.promptCount = (draft.promptCount ?? 0) + 1;
    });
  }

  /** How a turn ends: when it does, or as it did. */
  private outcomeOf(turnId: string): Promise<TurnOutcome> {
    const pending = this.turnResolvers.get(turnId);
    if (pending) {
      return new Promise((resolve) => {
        this.turnResolvers.set(turnId, (outcome) => {
          pending(outcome);
          resolve(outcome);
        });
      });
    }
    const row = this.store.turns.get(turnId);
    if (row?.status === "completed") {
      return Promise.resolve({ status: "completed", stopReason: row.stopReason });
    }
    if (row?.status === "error") {
      return Promise.resolve({ status: "error", error: row.error ?? "unknown error" });
    }
    return Promise.resolve({ status: "cancelled" });
  }

  /**
   * Queue a prompt whose turn is already recorded — one sent while the
   * task waited to revive (`AgentRuntime.promptWhileReviving`) — exactly as
   * `prompt` queues its own.
   */
  enqueuePrompt(
    turnId: string,
    text: string,
    options?: PromptOptions,
  ): { turnId: string; completed: Promise<TurnOutcome> } {
    const completed = new Promise<TurnOutcome>((resolve) => {
      this.turnResolvers.set(turnId, resolve);
    });

    // Sort the task into one of three states: dead (settle the turn now),
    // spawning (queue — start()'s tail drains, or settles errors on failure),
    // or live (queue + kick the drain unless something already will).
    const hasSession = this.client !== null && this.sessionId !== null;
    const spawning = this.startCalled && this.status === "starting";
    if (this.disposed) {
      this.settleQueuedTurn(turnId, { status: "cancelled" });
      return { turnId, completed };
    }
    if (!hasSession && !spawning) {
      this.settleQueuedTurn(turnId, {
        status: "error",
        error: "agent task is not started",
      });
      return { turnId, completed };
    }

    const { front, ...extras } = options ?? {};
    const entry: QueuedPrompt = { turnId, text, ...extras };
    if (front) this.pendingPrompts.unshift(entry);
    else this.pendingPrompts.push(entry);
    // Kick the drain unless a turn is in flight (live or replay — a
    // session/load replay holds currentTurn for its whole window, manual
    // refresh included), a draining loop will pick this up, a sign-in block
    // holds the queue (authenticate()/retryHeldPrompt() restarts it), or
    // the spawn in flight will (start()'s tail).
    if (
      hasSession &&
      !this.currentTurn &&
      !this.draining &&
      !this.authBlocked &&
      !this.compacting()
    ) {
      void this.drainQueue();
    }
    return { turnId, completed };
  }

  /**
   * Drop one queued prompt (the panel's ✕ on a queued row): delete its
   * transcript rows and resolve its handle cancelled. No-op if the turn
   * already started running.
   *
   * Announces the settle like every other terminal path (MET-208). Deleting
   * the rows is not itself an announcement: listeners that track a turn from
   * outside the transcript — the persisted prompt round behind the sidebar —
   * only learn a turn is over from this event, and a round that never hears
   * it stays live.
   */
  removeQueuedPrompt(turnId: string): void {
    const index = this.pendingPrompts.findIndex((p) => p.turnId === turnId);
    if (index === -1) return;
    this.pendingPrompts.splice(index, 1);
    for (const entry of this.store.entriesForTask(this.taskId)) {
      if (entry.turnId === turnId) this.store.entries.delete(entry.id);
    }
    this.store.turns.delete(turnId);
    this.resolveTurn(turnId, { status: "cancelled" });
    this.deps.hooks.emit("agent:turn-settled", {
      taskId: this.taskId,
      turnId,
      status: "cancelled",
      at: Date.now(),
    });
  }

  /** Flip a queued turn's row to its terminal state and resolve its handle. */
  private settleQueuedTurn(
    turnId: string,
    outcome: Extract<TurnOutcome, { status: "cancelled" | "error" }>,
  ): void {
    const at = Date.now();
    if (this.store.turns.get(turnId)) {
      this.store.turns.update(turnId, (draft) => {
        draft.status = outcome.status;
        draft.settledAt = at;
        if (outcome.status === "error") draft.error = outcome.error;
      });
    }
    this.resolveTurn(turnId, outcome);
    this.deps.hooks.emit("agent:turn-settled", {
      taskId: this.taskId,
      turnId,
      status: outcome.status,
      at,
    });
  }

  /** Resolve and clear a turn's prompt-handle promise, if one is pending. */
  private resolveTurn(turnId: string, outcome: TurnOutcome): void {
    const resolve = this.turnResolvers.get(turnId);
    if (!resolve) return;
    this.turnResolvers.delete(turnId);
    resolve(outcome);
  }

  /** Answer a pending permission request this task raised. */
  respondPermission(
    requestId: string,
    response: RequestPermissionResponse,
  ): void {
    this.permissionBroker.respond(requestId, response);
  }

  /** Set permissions to auto from a permission ask: what
   *  `@permissions:auto` does from its turn on, at once, and the requests
   *  waiting now granted with it. */
  autoApprove(): void {
    this.writeApproval("auto");
    this.permissionBroker.grantAll();
  }

  private async drainQueue(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (
        !this.disposed &&
        this.pendingPrompts.length > 0 &&
        !this.compacting()
      ) {
        const status = await this.runTurn(this.pendingPrompts.shift()!);
        // Don't march the rest of the queue through the same failure (e.g.
        // an auth block); remaining rows stay visibly queued and resume on
        // the next successful send.
        if (status === "error") break;
      }
    } finally {
      this.draining = false;
    }
    if (this.drainAgain) {
      this.drainAgain = false;
      if (!this.currentTurn && !this.authBlocked) void this.drainQueue();
    }
  }

  private async runTurn(queued: QueuedPrompt): Promise<AgentTurnStatus> {
    const { turnId, text } = queued;
    if (!this.client || !this.sessionId) {
      this.settleQueuedTurn(turnId, {
        status: "error",
        error: "agent task is not started",
      });
      return "error";
    }
    const sessionId = this.sessionId;

    // First prompt names the task — minus a leading reference blockquote,
    // which is the quoted document passage, not what the user asked — until
    // the agent names it (`rename`). The row is the only copy of the name,
    // so a revived session keeps whatever it was called.
    const row = this.store.tasks.get(this.taskId);
    if (row && !row.titleSource && row.title === UNNAMED_TITLE) {
      const named = splitLeadingQuote(text).rest.trim() || text;
      this.store.tasks.update(this.taskId, (draft) => {
        draft.title = named.length > 60 ? `${named.slice(0, 57)}…` : named;
      });
    }

    // Promote the rows prompt() queued (same ids — the queued row becomes
    // the running row; the user entry is already in the transcript).
    this.store.turns.update(turnId, (draft) => {
      draft.status = "running";
      draft.sessionId = sessionId;
    });

    const settled = releaseSignal();
    this.currentTurn = {
      turnId,
      joiner: new MarkdownJoiner(),
      run: null,
      planEntryId: null,
      userText: text,
      prompt: queued,
      entries: this.store.liveEntryWriter,
      settled,
    };
    this.turnUsageUpdates = [];
    this.setStatus("running");
    this.startTurnCompaction(queued);

    try {
      // Tool steering rides the MCP server's own initialize.instructions
      // (mcp-server.ts), not a prompt preamble — prompts carry only user
      // content and context parts.
      const blocks = await this.promptBlocks(queued, this.client);
      // Stopped, failed (the harness exited) or closed while a setting
      // switched: the turn is settled already and its prompt must not go.
      // Its own status stands — an error stops the drain, so the prompts
      // behind it stay queued instead of failing on a closed connection.
      if (!blocks) return this.settledStatus(turnId);
      const response = await this.answerUnlessSettled(
        turnId,
        this.client.prompt(sessionId, blocks),
        settled.released,
      );
      if (!response) return this.settledStatus(turnId);
      // A turn that reached the model clears any auth block and marks this
      // harness signed in on this machine (the only reliable signal — there
      // is no ahead-of-time probe, per the auth spike). Written through the
      // KV collection so the harness
      // picker's indicator updates live.
      this.clearAuthBlock();
      this.markSignedIn();
      // Settled while the answer was landing (the same tick): its status
      // stands, and what the answer says the turn spent still counts.
      const status =
        this.currentTurn?.turnId !== turnId
          ? this.settledStatus(turnId)
          : this.finishTurn(response.stopReason, "completed");
      this.recordTurnUsage(turnId, response, this.takeTurnUsageUpdates());
      return status;
    } catch (error) {
      return this.failTurn(queued, error);
    }
  }

  /**
   * A turn whose prompt failed. One settled already (a cancel the harness
   * answered with an error, the process exiting) keeps its status: the
   * failure is only the harness's answer to that.
   */
  private failTurn(queued: QueuedPrompt, error: unknown): AgentTurnStatus {
    const { turnId } = queued;
    if (this.currentTurn?.turnId !== turnId) {
      this.recordTurnUsage(turnId, null, this.takeTurnUsageUpdates());
      return this.settledStatus(turnId);
    }
    const message = errorMessage(error);
    // Auth-blocked state is task-row state: methods + hint land on the
    // row, the failed prompt's text is held for a retry after sign-in.
    if (needsSignIn(this.adapter, message)) {
      this.enterAuthBlock(queued);
    }
    this.warn("turn error", message);
    const status = this.finishTurn(undefined, "error", message);
    this.recordTurnUsage(turnId, null, this.takeTurnUsageUpdates());
    return status;
  }

  /**
   * ACP `authenticate` with one of the methods on the task row, then retry
   * the held prompt. Fails as a value — for out-of-band methods (terminal
   * logins; both claude-code and OpenCode today) the adapter typically
   * rejects, and the UI falls back to showing the method's description as
   * instructions plus the "I've signed in" retry affordance.
   */
  async authenticate(
    methodId: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.client) return { ok: false, error: "agent task is not started" };
    try {
      await this.client.authenticate(methodId);
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    this.retryHeldPrompt();
    return { ok: true };
  }

  /**
   * Sign in with the harness's own `loginCommand` (MET-304). The command
   * opens the browser and returns once the user has finished there, so it
   * may run for minutes. Fails as a value, like `authenticate`: no
   * command, a shell that can't run one (the web), a non-zero exit or a
   * sign-in left unfinished. The held prompt is the runtime's to retry
   * (`AgentRuntime.logIn`): this process still holds the old login. A
   * second call while one runs (the chat's card and the widget's) waits on
   * it: one browser sign-in at a time.
   */
  logIn(): Promise<{ ok: true } | { ok: false; error: string }> {
    this.loggingIn ??= this.runLogIn().finally(() => {
      this.loggingIn = undefined;
    });
    return this.loggingIn;
  }

  private async runLogIn(): Promise<{ ok: true } | { ok: false; error: string }> {
    const command = this.harness.loginCommand;
    if (!command) {
      return { ok: false, error: `${this.harness.label} has no login command` };
    }
    try {
      // In the env the harness runs with: a config dir set there is the
      // account store its sessions read.
      const { exitCode } = await this.deps.proc.runShellCommand(
        exportEnv(this.harness.env) + command,
        { timeoutMs: LOGIN_TIMEOUT_MS },
      );
      if (exitCode !== 0) {
        return { ok: false, error: `\`${command}\` exited with ${exitCode}` };
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    // Closed while the user was in the browser: its held turn stays as it
    // failed, for the session that revives it.
    if (this.disposed) return { ok: false, error: "agent task was closed" };
    return { ok: true };
  }

  /** The prompt a sign-in interrupted, handed over with the block cleared:
   *  the runtime retries it on the process that takes over. */
  takeHeldPrompt(): QueuedPrompt | undefined {
    const held = this.heldPrompt;
    this.heldPrompt = undefined;
    this.clearAuthBlock();
    return held;
  }

  /**
   * Switch one of the session's settings (mode, model, …) — MET-81. Allowed
   * mid-turn: ACP permits it and adapters apply it from the next turn on.
   * The row is written from the client's callback, so a rejected switch
   * leaves it showing the real current value. Errors as values, like
   * `authenticate`.
   */
  async setConfigOption(
    optionId: string,
    value: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.client || !this.sessionId) {
      return { ok: false, error: "agent session is not ready" };
    }
    const category =
      this.client
        .sessionConfigOptions(this.sessionId)
        .find((option) => option.id === optionId)?.category ?? "other";
    try {
      await this.client.setSessionConfigOption(
        this.sessionId,
        optionId,
        value,
      );
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    captureEvent("agent_session_config_changed", {
      harness: this.harness.id,
      category,
    });
    return { ok: true };
  }

  /**
   * The agent names the session (`session_rename`): once, and never to a
   * name another of the workspace's sessions goes by, so sessions stay
   * told apart. A refused duplicate leaves the rename unspent. Errors as
   * values, worded for the agent that called.
   */
  rename(title: string): { ok: true } | { ok: false; error: string } {
    const row = this.store.tasks.get(this.taskId);
    if (!row) return { ok: false, error: "agent task is not started" };
    if (row.titleSource === "agent") {
      return {
        ok: false,
        error: `This session is already named "${row.title}"; keep it.`,
      };
    }
    // By workspace key: a workspace reopened under another spelling
    // (C:\Work, c:\work) keeps its saved sessions under the old one.
    const workspace = workspaceKey(this.workspacePath);
    const taken = this.store.tasks.toArray
      .filter(
        (other) =>
          other.taskId !== this.taskId &&
          workspaceKey(other.workspacePath) === workspace &&
          other.status !== "unavailable",
      )
      .map((other) => other.title);
    if (taken.some((name) => name.toLowerCase() === title.toLowerCase())) {
      return {
        ok: false,
        error:
          `Another session in this workspace is already named "${title}". ` +
          `Pick a name that tells this session apart from: ` +
          `${taken.map((name) => `"${name}"`).join(", ")}.`,
      };
    }
    this.store.tasks.update(this.taskId, (draft) => {
      draft.title = title;
      draft.titleSource = "agent";
      draft.updatedAt = Date.now();
    });
    return { ok: true };
  }

  /** Mark this harness signed in on this machine, once per task. */
  private markSignedIn(): void {
    if (this.signedInMarked) return;
    this.signedInMarked = true;
    const kv = this.deps.kv.collection(AGENT_KV_NAMESPACE);
    const key = `auth:${this.harness.id}`;
    if (kv.get(key)) {
      kv.update(key, (draft) => {
        draft.value = true;
      });
    } else {
      kv.insert({ key, value: true });
    }
  }

  /**
   * The harness's answer to a turn's prompt, or null once the turn is
   * settled without it (a cancel). The prompts behind a cancelled turn wait
   * for its answer, which comes after the turn's last updates, so those
   * don't land in the next turn; but no longer than `CANCEL_GRACE_MS`, for
   * a harness that hung on the turn never answers (MET-319). Whenever the
   * answer lands, or fails, it counts what the turn spent, with the usage
   * updates the turn streamed.
   */
  private async answerUnlessSettled(
    turnId: string,
    answer: Promise<PromptResponse>,
    released: Promise<null>,
  ): Promise<PromptResponse | null> {
    const response = await Promise.race([answer, released]);
    if (response) return response;
    const updates = this.takeTurnUsageUpdates();
    const counted = answer.then(
      (late) => this.recordTurnUsage(turnId, late, updates),
      () => this.recordTurnUsage(turnId, null, updates),
    );
    await settleWithin(counted, CANCEL_GRACE_MS);
    return null;
  }

  /** How a turn was settled — by a cancel, or by the harness exiting. */
  private settledStatus(turnId: string): AgentTurnStatus {
    return this.store.turns.get(turnId)?.status ?? "cancelled";
  }

  /** What goes on the wire for a prompt: its settings switched to first,
   *  then its text and parts, with its commands where the harness runs
   *  them. Null when its turn was stopped meanwhile. */
  private async promptBlocks(
    { turnId, text, contextParts, config, approval, ...asked }: QueuedPrompt,
    client: NotefigAcpClient,
  ): Promise<ContentBlock[] | null> {
    if (approval) this.writeApproval(approval);
    await this.switchSettings(config);
    if (this.disposed || this.currentTurn?.turnId !== turnId) return null;
    return placeCommands(
      this.adapter,
      composePrompt({
        text,
        contextParts,
        capabilities: { embeddedContext: client.embeddedContextCapability },
      }),
      commandsToRun(this.adapter.compaction?.command, asked),
    );
  }

  /**
   * The settings a prompt asked for (a `@model:` directive), switched to
   * before its turn: by category, against what the session offers now. One
   * it doesn't offer, or one the harness refuses, is skipped — the prompt
   * still goes, on the setting the row shows.
   */
  private async switchSettings(changes: PromptConfigChange[] = []): Promise<void> {
    for (const { category, value } of changes) {
      const option = this.store.tasks
        .get(this.taskId)
        ?.configOptions?.find((entry) => entry.category === category);
      if (!option || option.currentValue === value) continue;
      if (!settingChoices(option).some((choice) => choice.value === value)) {
        this.warn("setting not offered", `${category}=${value}`);
        continue;
      }
      const switched = await this.setConfigOption(option.id, value);
      if (!switched.ok) this.warn("setting switch failed", switched.error);
    }
  }

  /** What a prompt told the session about its permission requests
   *  (`@permissions:`), from its turn on. */
  private writeApproval(approval: NonNullable<QueuedPrompt["approval"]>): void {
    if (!this.store.tasks.get(this.taskId)) return;
    this.store.tasks.update(this.taskId, (draft) => {
      draft.autoApprove = approval === "auto" ? true : undefined;
    });
  }

  private writeConfigOptions(options: SessionConfigSelect[]): void {
    if (this.store.tasks.get(this.taskId)) {
      this.store.tasks.update(this.taskId, (draft) => {
        draft.configOptions = options;
      });
    }
    this.announceCatalog({ configOptions: options });
  }

  /** The session's commands and skills, kept on the row like its settings.
   *  Arrives between turns (Claude sends it right after session/new) as
   *  readily as during one, and never becomes a transcript entry. */
  private writeCommands(commands: AvailableCommand[]): void {
    if (this.store.tasks.get(this.taskId)) {
      this.store.tasks.update(this.taskId, (draft) => {
        draft.commands = commands;
      });
    }
    this.announceCatalog({ commands });
  }

  /** What this session says its harness offers, for whoever keeps it
   *  beyond the task (`agent:catalog`). */
  private announceCatalog(
    offer: Pick<CoreHookMap["agent:catalog"], "configOptions" | "commands">,
  ): void {
    this.deps.hooks.emit("agent:catalog", {
      taskId: this.taskId,
      harnessId: this.harness.id,
      workspacePath: this.workspacePath,
      ...offer,
    });
  }

  /**
   * Clear the auth block and re-send the prompt it interrupted (jumping the
   * queue — it was sent before anything queued behind it). Also the "I've
   * signed in" affordance for out-of-band logins: optimistic, since there's
   * no probe — if the user isn't actually signed in, the retry re-raises
   * the block.
   */
  retryHeldPrompt(): void {
    const held = this.heldPrompt;
    this.heldPrompt = undefined;
    this.clearAuthBlock();
    if (this.currentStatus === "error") this.setStatus("idle");
    if (held) {
      // Re-queue the ORIGINAL rows: the failed turn goes back to "queued"
      // (clearing its error also removes the stale "Turn failed" bubble) and
      // its user entry stays put — no duplicate transcript rows. The first
      // attempt's prompt handle already resolved as error (resolveTurn
      // no-ops on the reused turnId), which is fine: programmatic callers
      // saw the auth failure; the retry is UI-driven.
      this.failedPrompts.delete(held.turnId);
      reopenTurn(this.store, this.deps.hooks, this.taskId, held.turnId);
      this.pendingPrompts.unshift(held);
      if (!this.currentTurn && !this.draining) {
        void this.drainQueue();
      }
    } else if (
      this.pendingPrompts.length > 0 &&
      !this.currentTurn &&
      !this.draining
    ) {
      // Nothing held, but prompts queued up behind the block — resume them.
      void this.drainQueue();
    }
  }

  /** What a failed turn of this runtime was sent with; undefined for one
   *  it didn't send (a turn from before a restart). */
  failedPrompt(turnId: string): QueuedPrompt | undefined {
    return this.failedPrompts.get(turnId);
  }

  /** Whether the agent's process ended under the task: the session is
   *  reached again only by a restart (`AgentRuntime.getOrRevive`). */
  get exited(): boolean {
    return this.exitedValue;
  }

  /**
   * Run a failed turn again on this session, sent as it was the first time:
   * its rows go back to "queued" (`reopenTurn`) and it jumps the queue, as
   * it was sent before anything waiting behind it. The turn a sign-in
   * interrupted is the held prompt's retry. False for a turn that hasn't
   * failed.
   */
  retryTurn(prompt: QueuedPrompt): boolean {
    if (this.store.turns.get(prompt.turnId)?.status !== "error") return false;
    // The failure's own drain may not have stopped yet: it would leave the
    // retry queued behind it.
    if (this.draining) this.drainAgain = true;
    if (this.heldPrompt?.turnId === prompt.turnId) {
      this.retryHeldPrompt();
      return true;
    }
    this.failedPrompts.delete(prompt.turnId);
    reopenTurn(this.store, this.deps.hooks, this.taskId, prompt.turnId);
    if (this.currentStatus === "error") this.setStatus("idle");
    const { turnId, text, ...extras } = prompt;
    void this.enqueuePrompt(turnId, text, { ...extras, front: true, resent: true });
    return true;
  }

  /**
   * Give up the prompts waiting in an exited task's queue, to the task that
   * restarts it: each with the resolver of the handle its sender holds.
   */
  handOverQueue(): { prompt: QueuedPrompt; resolve: (outcome: TurnOutcome) => void }[] {
    return this.pendingPrompts.splice(0).map((prompt) => {
      const resolve = this.turnResolvers.get(prompt.turnId) ?? (() => {});
      this.turnResolvers.delete(prompt.turnId);
      return { prompt, resolve };
    });
  }

  /** Auth-blocked is task-row state (Stage 4): methods + hint, held prompt. */
  private enterAuthBlock(held: QueuedPrompt): void {
    this.authBlocked = true;
    this.heldPrompt = held;
    this.authHintValue = this.client?.authHint ?? this.harness.authHint;
    if (this.store.tasks.get(this.taskId)) {
      this.store.tasks.update(this.taskId, (draft) => {
        draft.authRequired = true;
        draft.authMethods = this.client?.availableAuthMethods ?? [];
        draft.authHint = this.authHintValue;
      });
    }
  }

  private clearAuthBlock(): void {
    this.authBlocked = false;
    this.authHintValue = undefined;
    if (this.store.tasks.get(this.taskId)) {
      this.store.tasks.update(this.taskId, (draft) => {
        draft.authRequired = false;
        draft.authHint = undefined;
      });
    }
  }

  /** Whether the session is compacting: its prompts wait meanwhile. */
  private compacting(): boolean {
    return this.store.tasks.get(this.taskId)?.compaction?.status === "compacting";
  }

  private writeCompaction(compaction: AgentTaskCompaction | undefined): void {
    const row = this.store.tasks.get(this.taskId);
    if (!row || (!compaction && !row.compaction)) return;
    this.store.tasks.update(this.taskId, (draft) => {
      draft.compaction = compaction;
    });
  }

  /** A compaction that is running stops being told: it ended, or nothing
   *  will report its end (its turn did, its process is gone). A failure
   *  stays until the next prompt. */
  private endCompaction(): void {
    if (this.compacting()) this.writeCompaction(undefined);
  }

  /** A turn starting: a failed compaction is told until the next prompt,
   *  and one this prompt asks for shows from the moment it is sent. */
  private startTurnCompaction(queued: QueuedPrompt): void {
    const asks = queued.compact === true && !!this.adapter.compaction;
    this.writeCompaction(asks ? { status: "compacting", turnId: queued.turnId } : undefined);
  }

  /** A turn settling: its compaction ends with it, unless the harness's
   *  outlives it (Devin) — then the session stays busy until it reports an
   *  end. The task's status after the turn. */
  private settleTurnCompaction(turnStatus: AgentTurnStatus): AgentTaskStatus {
    if (turnStatus === "error") {
      this.endCompaction();
      return "error";
    }
    const outlives = turnStatus === "completed" && this.adapter.compaction?.outlivesTurn === true;
    if (!outlives) this.endCompaction();
    return this.compacting() ? "running" : "idle";
  }

  /**
   * What the harness says about a compaction — one it was asked for, or
   * one it started itself mid-turn. It belongs to the turn it ran in, if
   * any. Its end releases the prompts that waited on it.
   */
  private handleCompaction(signal: CompactionSignal): void {
    const current = this.store.tasks.get(this.taskId)?.compaction;
    const turnId = this.currentTurn?.turnId ?? current?.turnId;
    const at = turnId ? { turnId } : {};
    if (signal.status === "in_progress") {
      if (current?.status !== "compacting") this.writeCompaction({ status: "compacting", ...at });
      return;
    }
    if (signal.status === "completed") this.markCompacted(turnId, signal);
    this.writeCompaction(
      signal.status === "failed" ? { status: "failed", ...at, error: signal.error } : undefined,
    );
    this.releaseAfterCompaction();
  }

  /** The transcript's line where a compaction finished: what came before
   *  it, the agent holds only as its summary. A replay leaves none — the
   *  line is for a compaction seen as it happened. */
  private markCompacted(
    turnId: string | undefined,
    { id: compactionId, summary }: { id?: string; summary?: string },
  ): void {
    const turn = this.currentTurn;
    if (turn?.entries instanceof ReplayStage) return;
    const entries = turn?.entries ?? this.store.liveEntryWriter;
    const existing = compactionId ? this.compactionEventIds.get(compactionId) : undefined;
    if (existing) {
      // A repeat patches its line: a summary it sends replaces the one kept.
      if (summary) {
        entries.update(existing, (draft) => {
          draft.text = summary;
        });
      }
      return;
    }
    const owner = turn?.turnId ?? turnId;
    if (!owner) return;
    if (turn) this.closeRun(turn);
    const id = newEventId();
    if (compactionId) this.compactionEventIds.set(compactionId, id);
    entries.insert({
      id,
      taskId: this.taskId,
      turnId: owner,
      type: "compaction",
      ...(summary ? { text: summary } : {}),
    });
  }

  /** A compaction past its turn has ended: the session is free again, and
   *  the prompts that waited go. */
  private releaseAfterCompaction(): void {
    if (this.currentTurn || this.disposed) return;
    if (this.status === "running") this.setStatus("idle");
    if (this.client && this.sessionId && !this.authBlocked) void this.drainQueue();
  }

  private finishTurn(
    stopReason: string | undefined,
    turnStatus: AgentTurnStatus,
    error?: string,
  ): AgentTurnStatus {
    const turn = this.currentTurn;
    if (!turn) return turnStatus;

    // Land any buffered assistant text before sealing the turn.
    this.closeRun(turn);

    // A finished turn means its tools are no longer running — resolve any that
    // never received a terminal update so nothing spins forever.
    this.resolveLingeringToolCalls(turn.entries, turn.turnId, turnStatus);

    // One settle time for every record of this turn: the row here, the
    // task's last settle, the prompt round's, and the "seen as it landed"
    // mark downstream.
    const at = Date.now();
    this.store.turns.update(turn.turnId, (draft) => {
      draft.status = turnStatus;
      draft.stopReason = stopReason;
      draft.settledAt = at;
      if (error) draft.error = error;
    });
    if (turnStatus === "error" && turn.prompt) {
      this.failedPrompts.set(turn.turnId, turn.prompt);
    }
    // What the user should hear about outlives the turn row on the task
    // row. A cancel was the user's own doing and says nothing.
    if (
      (turnStatus === "completed" || turnStatus === "error") &&
      this.store.tasks.get(this.taskId)
    ) {
      const lastSettled = { turnId: turn.turnId, at, status: turnStatus };
      this.store.tasks.update(this.taskId, (draft) => {
        draft.lastSettled = lastSettled;
      });
    }
    this.deps.hooks.emit("agent:turn-settled", {
      taskId: this.taskId,
      turnId: turn.turnId,
      status:
        turnStatus === "error"
          ? "error"
          : turnStatus === "cancelled"
            ? "cancelled"
            : "completed",
      at,
    });

    this.resolveTurn(
      turn.turnId,
      turnStatus === "error"
        ? { status: "error", error: error ?? "unknown error" }
        : turnStatus === "cancelled"
          ? { status: "cancelled" }
          : { status: "completed", stopReason },
    );

    this.currentTurn = null;
    turn.settled?.release();
    this.setStatus(this.settleTurnCompaction(turnStatus));
    if (turnStatus === "completed") {
      this.deps.hooks.emit("agent:turn-completed", {
        taskId: this.taskId,
        turnId: turn.turnId,
        workspacePath: this.workspacePath,
        prompt: turn.userText,
        harnessId: this.harness.id,
      });
    }
    return turnStatus;
  }

  /**
   * Normalize what a settled turn spent and land it everywhere it counts:
   * the turn row (in memory), the session total on the task row (durable),
   * and `agent:usage` for whoever keeps usage beyond the task. Every harness
   * difference is resolved in `normalizeTurnUsage`; nothing past this point
   * knows which harness reported it.
   */
  private recordTurnUsage(
    turnId: string,
    response: PromptResponse | null,
    turnUpdates: UsageUpdate[],
  ): void {
    const row = this.store.tasks.get(this.taskId);
    const { usage, costTotal } = normalizeTurnUsage({
      usage: this.adapter.usage,
      response,
      lastUpdate: this.lastUsageUpdate,
      turnUpdates,
      model: currentModel(row?.configOptions),
      // The first baseline is what the session has already been charged:
      // a harness whose running total survives a revival then counts only
      // what's new, and one whose total restarted reports below it — which
      // the normalizer reads as a restart.
      costBaseline: this.costBaseline ?? row?.usage?.total.cost?.amount ?? 0,
    });
    if (costTotal !== null) this.costBaseline = costTotal;

    if (this.store.turns.get(turnId)) {
      this.store.turns.update(turnId, (draft) => {
        draft.usage = usage;
      });
    }
    if (!usage) return;
    if (row) {
      // Built from the stored row, not the draft: the new summary must hold
      // plain data — draft proxies inside it can't be persisted once the
      // mutation ends, and a failed persist rolls the whole write back.
      const next = addTurn(row.usage ?? emptySessionUsage(), usage);
      this.store.tasks.update(this.taskId, (draft) => {
        draft.usage = next;
      });
    }
    this.deps.hooks.emit("agent:usage", {
      taskId: this.taskId,
      turnId,
      workspacePath: this.workspacePath,
      harnessId: this.harness.id,
      at: Date.now(),
      usage,
    });
  }

  /** The usage updates the running turn has streamed, handed over once. */
  private takeTurnUsageUpdates(): UsageUpdate[] {
    const updates = this.turnUsageUpdates;
    this.turnUsageUpdates = [];
    return updates;
  }

  /** A `usage_update`: the live context fill, and the running cost the next
   *  settled turn is measured against. Arrives between turns as readily as
   *  during one, and never becomes a transcript entry. A subagent's (Devin
   *  tags them) counts toward the turn's tokens only: its context is its
   *  own, not the session's. */
  private recordUsageUpdate(update: UsageUpdate): void {
    if (this.currentTurn) this.turnUsageUpdates.push(update);
    if (!isMainAgent(this.adapter, update)) return;
    this.lastUsageUpdate = update;
    this.announceLimits(update);
    const row = this.store.tasks.get(this.taskId);
    if (!row) return;
    const context = contextFrom(update);
    const current = row.usage?.context;
    // Some harnesses repeat each update (Devin, once per agent in the chain).
    if (current?.used === context.used && current.size === context.size) return;
    const next = { ...(row.usage ?? emptySessionUsage()), context };
    this.store.tasks.update(this.taskId, (draft) => {
      draft.usage = next;
    });
  }

  /** Account limits riding a `usage_update` (Claude's rate-limit windows),
   *  announced when they change. Not task state: they belong to the harness
   *  account. A session/load replay's are history, so never announced. */
  private announceLimits(update: UsageUpdate): void {
    if (this.currentTurn?.entries instanceof ReplayStage) return;
    const limits = limitsFrom(this.adapter, update);
    if (!limits) return;
    const key = JSON.stringify(limits);
    if (key === this.lastLimitsKey) return;
    this.lastLimitsKey = key;
    this.deps.hooks.emit("agent:usage-limits", {
      taskId: this.taskId,
      harnessId: this.harness.id,
      at: Date.now(),
      limits,
    });
  }

  /** The updates that are the task's, not a turn's: they land between
   *  turns as readily as during one. True when `update` was one. */
  private handleTaskUpdate(update: SessionUpdate): boolean {
    if (update.sessionUpdate === "usage_update") {
      this.recordUsageUpdate(update);
      return true;
    }
    // Tool calls coalesce at the task level, so a final tool_call_update
    // that arrives at/after the turn boundary still lands.
    if (isToolCallUpdate(update)) {
      this.upsertToolEntry(update);
      return true;
    }
    if (update.sessionUpdate === "available_commands_update") {
      this.writeCommands(update.availableCommands);
      return true;
    }
    // Compaction is session state, never a transcript entry; the summary
    // it streams is the harness's to keep.
    if (update.sessionUpdate === "compaction_update") {
      const signal = acpCompactionSignal(update);
      if (signal) this.handleCompaction(signal);
      return true;
    }
    if (update.sessionUpdate === "compaction_summary_chunk") return true;
    // Mode/config changes are session state the client already folded into
    // the task row (MET-81); they never become transcript entries.
    return isSessionConfigUpdate(update);
  }

  handleSessionUpdate(notification: SessionNotification): void {
    const update = notification.update;
    if (this.handleTaskUpdate(update)) return;

    const turn = this.currentTurn;
    if (!turn) return; // other updates need a turn to attach to

    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        // A reply after a thought closes the thought run (order-preserving);
        // assistant text additionally rides the markdown joiner.
        if (turn.run?.kind === "thought") this.closeRun(turn);
        this.closeRunOfAnotherMessage(turn, update.messageId);
        const flushable = turn.joiner.processText(
          contentBlockText(update.content),
        );
        if (flushable) {
          this.appendToRun(turn, "assistant", flushable, update.messageId);
        }
        break;
      }
      case "agent_thought_chunk": {
        const chunk = contentBlockText(update.content);
        if (!chunk) break;
        // A thought after visible text closes the text run (and flushes any
        // markdown the joiner was still buffering, keeping order).
        if (turn.run?.kind !== "thought") this.closeRun(turn);
        this.closeRunOfAnotherMessage(turn, update.messageId);
        this.appendToRun(turn, "thought", chunk, update.messageId);
        break;
      }
      case "plan":
        this.upsertPlanEntry(turn, update);
        break;
      case "user_message_chunk": {
        // Only ever observed on session/load replay — live user entries are
        // inserted by prompt() itself, and adapters replay each historical
        // user message as a single chunk (MET-54 spike). Render as a real
        // user bubble so a revived transcript reads like the original.
        const chunk = contentBlockText(update.content);
        if (!chunk) break;
        this.closeRun(turn);
        // A replayed user message is a historical turn boundary: the whole
        // load streams through one TurnState, so the per-turn plan slot
        // must reset here or the next turn's plan overwrites this one's.
        turn.planEntryId = null;
        turn.entries.insert({
          id: newEventId(),
          taskId: this.taskId,
          turnId: turn.turnId,
          type: "user",
          text: chunk,
        });
        break;
      }
      default:
        // The rest — not rendered yet, but kept as transcript data rather
        // than dropped. Run boundaries are
        // left alone.
        turn.entries.insert({
          id: newEventId(),
          taskId: this.taskId,
          turnId: turn.turnId,
          type: "unknown",
          text: update.sessionUpdate,
          raw: update,
        });
        break;
    }
  }

  /**
   * One live plan per turn: the first `plan` update inserts the entry (a
   * peer of text/tools, so the open run closes and a following reply opens
   * a fresh entry after the plan); every later update replaces its contents
   * in place — ACP: "the client replaces the entire plan with each update".
   */
  private upsertPlanEntry(turn: TurnState, update: unknown): void {
    if (turn.planEntryId) {
      turn.entries.update(turn.planEntryId, (draft) => {
        draft.plan = update;
      });
      return;
    }
    this.closeRun(turn);
    const id = newEventId();
    turn.planEntryId = id;
    turn.entries.insert({
      id,
      taskId: this.taskId,
      turnId: turn.turnId,
      type: "plan",
      plan: update,
    });
  }

  /**
   * Coalesce a tool call into one entry keyed by toolCallId: the first tool_call
   * inserts, later updates (pending → in_progress → completed/failed) merge into
   * the same entry so the UI shows one transitioning card, not a stack. Keyed at
   * the task level so updates land even after the turn that started them ends.
   * Tool entries are first-class — not nested under a message.
   *
   * MCP tool names arrive prefixed (`mcp__notefig__widget_respond`,
   * confirmed on claude-agent-acp) and without `locations` — normalize the
   * former and derive the latter from `rawInput.path` so app tools render
   * exactly like any other tool call.
   */
  private upsertToolEntry(
    update: Extract<
      SessionNotification["update"],
      { sessionUpdate: "tool_call" | "tool_call_update" }
    >,
  ): void {
    const toolCallId = update.toolCallId;
    const existingId = toolCallId
      ? this.toolEventIds.get(toolCallId)
      : undefined;
    // No turn (a late tool_call_update at/after the turn boundary) means the
    // row it targets is already committed — write to the collections.
    const entries = this.currentTurn?.entries ?? this.store.liveEntryWriter;

    if (existingId) {
      entries.update(existingId, (draft) => {
        const previous = draft.toolCall as ToolCallUpdate | undefined;
        // ACP updates replace each field, so a shallow merge is correct —
        // except title/locations: a later update commonly omits `title`
        // (unchanged since the first tool_call) and may omit `rawInput.path`
        // entirely (e.g. a bare status flip); don't let either regress what
        // an earlier update already established.
        draft.toolCall = {
          ...previous,
          ...update,
          title: toolCallTitle(this.adapter, update) ?? previous?.title,
          locations:
            update.locations ??
            deriveToolLocations(update.rawInput, this.workspacePath) ??
            previous?.locations,
        };
      });
      // Read back rather than announce the draft: the merged row is what
      // the transcript now holds.
      const merged = this.store.entries.get(existingId);
      if (merged?.toolCall) {
        this.announceToolCall(merged.turnId, merged.toolCall);
      }
      return;
    }

    // A new tool call ends the open text/thought run, so the reply that
    // follows the tool renders below it (correct interleaving).
    if (this.currentTurn) this.closeRun(this.currentTurn);
    const id = newEventId();
    if (toolCallId) this.toolEventIds.set(toolCallId, id);
    const toolCall: ToolCallUpdate = {
      ...update,
      title: toolCallTitle(this.adapter, update),
      locations:
        update.locations ??
        deriveToolLocations(update.rawInput, this.workspacePath),
    };
    const turnId = this.currentTurn?.turnId ?? "";
    entries.insert({
      id,
      taskId: this.taskId,
      turnId,
      type: "tool_call",
      toolCallId: toolCallId ?? undefined,
      toolCall,
    });
    this.announceToolCall(turnId, toolCall);
  }

  /**
   * The live tool-call hook: every state a live turn's tool call reaches,
   * announced on the app bus for whoever tracks what turns do (the prompt
   * change attribution in modules/turn-writes/turn-writes.ts). A session/load replay
   * is history, not activity, and a turnless straggler belongs to no round.
   */
  private announceToolCall(turnId: string, toolCall: ToolCallUpdate): void {
    if (!turnId || this.currentTurn?.entries instanceof ReplayStage) return;
    this.deps.hooks.emit("agent:tool-call", {
      taskId: this.taskId,
      turnId,
      workspacePath: this.workspacePath,
      toolCall,
    });
  }

  /**
   * Flip this turn's still-open tool calls to a terminal status matching how
   * the turn ended: completed turns close them as "completed"; errored or
   * cancelled turns close them as "failed" (ACP's ToolCallStatus has no
   * "cancelled" — "failed" is the honest terminal state either way: the
   * tool did not finish). Turnless entries (`turnId: ""` — a tool_call that
   * arrived when no turn was current, e.g. an adapter straggler after
   * cancel) are swept too: no later turn will ever claim them, and they'd
   * otherwise spin forever (MET-104).
   */
  private resolveLingeringToolCalls(
    entries: AgentEntryWriter,
    turnId: string,
    turnStatus: AgentTurnStatus,
  ): void {
    const terminal = turnStatus === "completed" ? "completed" : "failed";
    for (const entry of entries.entriesForTask(this.taskId)) {
      if (entry.type !== "tool_call") continue;
      if (entry.turnId !== turnId && entry.turnId !== "") continue;
      const status = entry.toolCall?.status;
      if (status === "pending" || status === "in_progress" || status == null) {
        entries.update(entry.id, (draft) => {
          if (draft.toolCall) draft.toolCall.status = terminal;
        });
      }
    }
  }

  /**
   * Append streamed text to the turn's open run, opening one (with its
   * transcript entry) if none of this kind is open. Callers close a
   * different-kind run first — this only extends or opens.
   */
  private appendToRun(
    turn: TurnState,
    kind: StreamRun["kind"],
    text: string,
    messageId?: string | null,
  ): void {
    if (!turn.run || turn.run.kind !== kind) {
      turn.run = { kind, entryId: newEventId(), text, messageId: messageId ?? undefined };
      turn.entries.insert({
        id: turn.run.entryId,
        taskId: this.taskId,
        turnId: turn.turnId,
        type: kind,
        text,
      });
      return;
    }
    turn.run.text += text;
    const { entryId, text: runText } = turn.run;
    turn.entries.update(entryId, (draft) => {
      draft.text = runText;
    });
  }

  /**
   * A chunk of another ACP message than the open run's (ACP: "a change in
   * `messageId` indicates a new message has started") closes the run, so
   * each message is an entry of its own — two replies in one turn, as a
   * steered turn sends, never run together. A chunk that names no message
   * keeps today's coalescing.
   */
  private closeRunOfAnotherMessage(
    turn: TurnState,
    messageId: string | null | undefined,
  ): void {
    if (messageId && turn.run && turn.run.messageId !== messageId) {
      this.closeRun(turn);
    }
  }

  /**
   * Close the open run; the next chunk opens a fresh entry (that boundary is
   * what keeps thought/text/tool/plan entries chronological). Flushes the
   * markdown joiner first so assistant text it was still buffering (awaiting
   * a safe render boundary) lands before whatever interrupted it — the
   * joiner only ever holds assistant text, so its buffer is empty whenever a
   * thought run is the one being closed.
   */
  private closeRun(turn: TurnState): void {
    const tail = turn.joiner.flush();
    if (tail) this.appendToRun(turn, "assistant", tail);
    // Models emit whitespace-only chunks around tool calls ("\n\n" before a
    // tool_call opens a run that nothing else joins); a closed run that never
    // got visible text is transcript noise — drop its entry.
    if (turn.run && !turn.run.text.trim()) {
      turn.entries.delete(turn.run.entryId);
    }
    turn.run = null;
  }

  /**
   * session/cancel + resolve this task's pending permissions as cancelled.
   * Queued prompts drain too: each handle resolves cancelled and its turn
   * row flips to "cancelled" (rows persist in the transcript). Other tasks
   * are untouched.
   */
  async cancel(): Promise<void> {
    this.permissionBroker.cancelAll();
    for (const { turnId } of this.pendingPrompts.splice(0)) {
      this.settleQueuedTurn(turnId, { status: "cancelled" });
    }
    // A replay in flight isn't a cancellable turn: its synthetic turn row
    // lives in the stage (finishTurn would update a row that isn't in the
    // collection yet), and session/load runs to completion regardless.
    const replaying = this.currentTurn?.entries instanceof ReplayStage;
    if (this.client && this.sessionId && this.currentTurn && !replaying) {
      try {
        await this.client.cancel(this.sessionId);
      } catch {
        // best-effort; the process may already be gone
      }
      this.finishTurn("cancelled", "cancelled");
      this.setStatus("cancelled");
    } else if (this.client && this.sessionId && this.compacting() && !replaying) {
      // A compaction past its turn (Devin) is what runs: stop it.
      try {
        await this.client.cancel(this.sessionId);
      } catch {
        // best-effort; the process may already be gone
      }
      this.endCompaction();
      this.setStatus("cancelled");
    }
  }

  /**
   * cancel(), then delete the aborted running turn's transcript rows — the
   * Escape-to-restore path (MET-94): the prompt text goes back into the
   * composer, so its round must not linger in the history it was pulled
   * out of (mirrors removeQueuedPrompt's row cleanup for queued turns).
   *
   * Forgetting is only coherent while the agent hasn't responded yet: once
   * assistant output / tool calls exist, the harness's session context
   * contains a real exchange, and hiding it would leave the transcript
   * disagreeing with what the agent knows. So the responded check runs
   * AFTER cancel() resolves (finishTurn has settled the rows by then —
   * race-free), and a turn with any non-user entry keeps its rows as a
   * plain cancelled round. Returns whether the turn was forgotten, so the
   * caller knows whether to restore the prompt into the composer.
   */
  async cancelAndForgetTurn(): Promise<boolean> {
    const turnId = this.currentTurn?.turnId;
    await this.cancel();
    if (!turnId) return false;
    const turnEntries = this.store
      .entriesForTask(this.taskId)
      .filter((entry) => entry.turnId === turnId);
    if (turnEntries.some((entry) => entry.type !== "user")) return false;
    for (const entry of turnEntries) this.store.entries.delete(entry.id);
    this.store.turns.delete(turnId);
    return true;
  }

  /**
   * Re-sync this live task from the harness's own session store. ACP has no
   * change feed — a turn appended by another process (`claude --resume` in a
   * terminal) surfaces only through a fresh `session/load`. `session/close`
   * first tears down the adapter's in-memory session so the reload rebuilds
   * BOTH the transcript and the model's context from the merged store
   * (verified against claude-agent-acp — a repeat load alone re-syncs only
   * the transcript; docs/architecture/acp-two-way-spike.md §4.5). Close is
   * best-effort: an adapter without the method still gets the transcript
   * re-sync. Refusing to run mid-turn also keeps the fork hazard shut —
   * prompting a session that went stale under an external append forks the
   * harness's history tree and orphans the external branch.
   */
  async refreshFromHarness(): Promise<
    { ok: true } | { ok: false; error: string }
  > {
    if (!this.client || !this.sessionId) {
      return { ok: false, error: "agent task is not started" };
    }
    if (this.currentTurn || this.draining) {
      return { ok: false, error: "a turn is in progress" };
    }
    const sessionId = this.sessionId;
    // "starting" + a sessionId is the UI's session-loading state (MET-54) —
    // the composer holds input exactly as it does during revival.
    this.setStatus("starting");
    let resynced = false;
    try {
      // resumeSession installs its replay turn synchronously, so the whole
      // close+load window reads as "a turn is in flight" to prompt() — no
      // extra mode flag needed to keep the drain off the half-torn session.
      await withStartupTimeout(
        this.resumeSession(sessionId, this.currentMcpServers(), {
          closeFirst: true,
        }),
        "session/load",
      );
      this.setStatus("idle");
      resynced = true;
      return { ok: true };
    } catch (error) {
      const message = errorMessage(error);
      this.warn("session refresh failed", message);
      this.setStatus("error");
      return { ok: false, error: message };
    } finally {
      // Prompts sent during the refresh queued (see prompt()); run them now.
      // Only after a successful re-sync: a failed refresh can mean a dead
      // transport (handleTransportClose dropped the replay turn), and
      // draining would shove the queue into it — the prompts stay queued
      // (visible rows) instead.
      if (
        resynced &&
        this.pendingPrompts.length > 0 &&
        !this.authBlocked &&
        !this.currentTurn &&
        !this.draining
      ) {
        void this.drainQueue();
      }
    }
  }

  get authHint(): string | undefined {
    return this.authHintValue;
  }

  get currentStatus(): AgentTaskStatus {
    // The row is the source of truth once it exists (external writers like
    // the workspace-dispose demotion touch it directly); the field only
    // answers for the gap before upsertTaskRow's insert lands.
    return this.store.tasks.get(this.taskId)?.status ?? this.status;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const { turnId } of this.pendingPrompts.splice(0)) {
      this.settleQueuedTurn(turnId, { status: "cancelled" });
    }
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    await this.cancel();
    await Promise.all([this.transport?.close(), this.mcpEndpoint?.close()]);
  }

  /** Residual observability: signals that used to land in the diagnostics stream. */
  private warn(label: string, detail?: unknown): void {
    console.warn(`[agent ${this.taskId}] ${label}`, detail ?? "");
  }

  private upsertTaskRow(): void {
    const existing = this.store.tasks.get(this.taskId);
    if (existing) {
      // Revival: adopt the restored row — its title (the first prompt, or
      // the agent's name) and createdAt stand; only the lifecycle fields
      // flip.
      this.store.tasks.update(this.taskId, (draft) => {
        draft.status = this.status;
        draft.updatedAt = Date.now();
      });
      return;
    }
    this.store.tasks.insert({
      taskId: this.taskId,
      parentTaskId: this.parentTaskId,
      workspacePath: this.workspacePath,
      title: UNNAMED_TITLE,
      ...pickSessionMark(this.store.tasks.values(), this.workspacePath),
      status: this.status,
      harnessId: this.harness.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }

  private setStatus(status: AgentTaskStatus): void {
    // Dispose owns terminal state: any status write racing in after dispose
    // (a late start() failure, a straggling event) must not stomp what
    // demote/purge decided the row says. One guard here covers every path.
    if (this.disposed) return;
    this.status = status;
    if (this.store.tasks.get(this.taskId)) {
      this.store.tasks.update(this.taskId, (draft) => {
        draft.status = status;
        draft.updatedAt = Date.now();
      });
    }
  }

  private handleTransportClose(error?: AgentTransportError): void {
    // Dispose owns terminal state: it killed this transport itself, already
    // cancelled permissions/turns, and the row may since have been demoted
    // to "restored" — a late close event must not stomp any of that.
    if (this.disposed) return;
    this.exitedValue = true;
    this.permissionBroker.cancelAll();
    this.endCompaction();
    // "agent process exited (code N)" / "terminated (signal)" from the
    // transport — the difference between a silent dead task and a real reason.
    this.warn("transport closed", error?.message ?? "transport closed");
    if (this.currentTurn?.entries instanceof ReplayStage) {
      // A replay turn is staged, not a real turn row — finishTurn would
      // update a turn that was never inserted. Drop the stage (resumeSession
      // sees the cleared turn and aborts its commit) and record the error.
      this.currentTurn = null;
      this.setStatus("error");
    } else if (this.currentTurn) {
      this.finishTurn(
        undefined,
        "error",
        error?.message ?? "agent process ended",
      );
    } else if (this.currentStatus !== "unavailable") {
      // "unavailable" (failed session/load) must survive the adapter process
      // exiting afterward — it's a distinct, deletable end state, not an error.
      this.setStatus("error");
    }
  }
}

/** How long a probe's session is given to report after it opens: Claude
 *  sends its commands, Devin its settings, within this (spike: ~0.4–2s). */
const PROBE_SETTLE_MS = 2_000;
/** Each step of a probe (spawn, initialize, session/new, discard): a
 *  harness that hangs is "not found". Shorter than a task's, which the
 *  user is waiting on and a probe is not. */
const PROBE_STEP_TIMEOUT_MS = 10_000;

/**
 * The throwaway session a harness's catalog probe opens
 * (`CatalogProbeIo.probeSession`). It starts the way a task does — the
 * adapter's invoke hook, the transport, `initialize`, `session/new` with
 * the adapter's session params, each step under a startup timeout — but
 * offers no MCP server, never runs in a workspace (the harness would load
 * that project's hooks and servers before the user asked for anything),
 * and prompts nothing. It keeps what the session reports for a moment —
 * its settings, and the commands Claude sends right after `session/new` —
 * then deletes or closes it and stops the process.
 */
export async function probeHarnessSession({
  harness,
  adapter,
  createTransport,
  cwd,
  settleMs = PROBE_SETTLE_MS,
  timeoutMs = PROBE_STEP_TIMEOUT_MS,
}: {
  harness: HarnessDefinition;
  adapter: Pick<HarnessAdapter, "onInvoke" | "clientMeta">;
  /** The platform's (`proc.createAgentTransport`). */
  createTransport: AgentRuntimeDeps["proc"]["createAgentTransport"];
  /** A directory that is no workspace. */
  cwd: string;
  settleMs?: number;
  timeoutMs?: number;
}): Promise<HarnessCatalog | null> {
  const taskId = newTaskId();
  /** The transport once its start() has landed — never closed before:
   *  a desktop transport closed mid-start marks itself closed without a
   *  process to kill, and then ignores the close that would. */
  let transport: AgentTransport | null = null;
  let configOptions: SessionConfigSelect[] | null = null;
  let commands: AvailableCommand[] | null = null;
  const refuse = () => Promise.reject(new Error("no files in a probe"));

  try {
    // No MCP server, so every adapter settles no files; it's still asked,
    // so the session opens with the env and params a task's would.
    const prep = await invokeHarness(adapter, {
      workspacePath: cwd,
      harnessEnv: harness.env,
      gateWrites: false,
      mcpServer: undefined,
      writeFiles: refuse,
      warn: (label, detail) =>
        console.warn(`[probe ${harness.id}] ${label}`, detail ?? ""),
    });
    const started = createTransport({
      taskId,
      harness,
      workspacePath: cwd,
      extraEnv: prep.env,
    });
    const starting = started.start();
    try {
      await withStartupTimeout(starting, "spawn", timeoutMs);
    } catch (error) {
      // A process that comes up after the deadline: nothing stops it then,
      // so stop it as it lands.
      void starting.then(() => started.close()).catch(() => {});
      throw error;
    }
    transport = started;
    const client = new NotefigAcpClient({
      taskId,
      transport: started,
      // Never prompted, so nothing should ask; anything that does is
      // refused, allow options or not.
      autoGrant: false,
      permissionBroker: {
        request: async () => ({ outcome: { outcome: "cancelled" } }),
      },
      onSessionUpdate: ({ update }) => {
        if (update.sessionUpdate === "available_commands_update") {
          commands = update.availableCommands;
        }
      },
      onSessionConfigChange: (_sessionId, options) => {
        configOptions = options;
      },
      fs: { readTextFile: refuse, writeTextFile: refuse },
      clientMeta: adapter.clientMeta,
    });
    await withStartupTimeout(client.connect(), "initialize", timeoutMs);
    const { sessionId } = await withStartupTimeout(
      client.newSession(started.agentCwd ?? cwd, [], prep.sessionParams),
      "session/new",
      timeoutMs,
    );
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    // Leave nothing in the harness's history where it lets us; a close
    // (or neither) otherwise — the process stops either way.
    await withStartupTimeout(
      discardSession(client, sessionId),
      "session/delete",
      timeoutMs,
    ).catch(() => {});
    return { configOptions, commands };
  } catch (error) {
    console.warn(`Probing ${harness.id} for its catalog failed:`, error);
    return null;
  } finally {
    await (transport as AgentTransport | null)?.close().catch(() => {});
  }
}

async function discardSession(client: NotefigAcpClient, sessionId: string) {
  try {
    if (await client.deleteSession(sessionId)) return;
    await client.closeSession(sessionId);
  } catch {
    // Unsupported, or the harness is already going: the process stops next.
  }
}

declare module "@notefig/agent" {
  interface ToolServices {
    /** The workspace's files (`core.workspace(ws).files`). */
    files: WorkspaceFiles;
    /** Reading and adopting writes of any open workspace's text files. */
    documents: DocumentsApi;
    /** The dock: what the user has open (`core.layout`). */
    layout: Pick<LayoutApi, "read">;
    /** The live editors (`core.editors`): a document as the user sees it. */
    editors: Pick<EditorsApi, "markdownEditor" | "selectedText" | "get">;
    /** The workspace's sync (`core.workspace(ws).sync`): its claims gate
     *  every agent write while someone else is here. */
    sync: Pick<WorkspaceSync, "state" | "claimWrite">;
    /** The prompt widgets (`core.promptWidgets`): where a widget's
     *  document is now, for the context its prompts link to. */
    promptWidgets: { get(blobId: string): Pick<PromptWidget, "documentPath"> };
  }
}

/**
 * Per-workspace task registry. Owns workspace-level policy: trust
 * confirmation before the first spawn, harness config from settings —
 * never from document content.
 */
export class TaskManager {
  private readonly tasks = new Map<string, AgentTask>();

  constructor(
    private readonly deps: AgentRuntimeDeps,
    readonly workspacePath: string,
    /** Every live task of the runtime, by id. */
    private readonly live: Map<string, AgentTask> = new Map(),
  ) {}

  createTask(
    harness: HarnessDefinition,
    options?: { parentTaskId?: string },
  ): AgentTask {
    // Descending id: any lexicographically sorted task list is newest-first.
    return this.adoptTask(newTaskId(), harness, options?.parentTaskId);
  }

  /** Revival: rebuild the runtime for a restored row under its ORIGINAL
   *  taskId so transcript rows and `agent:<taskId>` layout tabs stay valid. */
  adoptTask(
    taskId: string,
    harness: HarnessDefinition,
    parentTaskId?: string,
  ): AgentTask {
    const task = new AgentTask(
      this.deps,
      taskId,
      this.workspacePath,
      harness,
      parentTaskId,
    );
    this.tasks.set(taskId, task);
    this.live.set(taskId, task);
    return task;
  }

  getTask(taskId: string): AgentTask | undefined {
    return this.tasks.get(taskId);
  }

  listTasks(): AgentTask[] {
    return [...this.tasks.values()];
  }

  async cancelTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    this.tasks.delete(taskId);
    this.live.delete(taskId);
    await task?.dispose();
  }

  async disposeAll(): Promise<void> {
    const tasks = this.listTasks();
    this.tasks.clear();
    for (const task of tasks) this.live.delete(task.taskId);
    await Promise.all(tasks.map((task) => task.dispose()));
  }
}

type ActionResult = { ok: true } | { ok: false; error: string };

/**
 * The live agent tasks of the app, and what drives them. The app never
 * holds an AgentTask directly — it goes through `core.agents` (agents.ts),
 * which drives tasks through this, and reads all state through the store.
 */
export interface AgentRuntime {
  /** The live task for an id, if it has a runtime. */
  task(taskId: string): AgentTask | undefined;
  manager(workspacePath: string): TaskManager | undefined;
  managerFor(workspacePath: string): TaskManager;
  /**
   * Create + start an agent task in a workspace. Owns the platform
   * transport choice so the UI never touches transport internals. Returns
   * synchronously: the task row exists (status "starting") before this
   * returns, so the UI can open the session's tab immediately — spawn +
   * handshake take seconds, and a failed start lands on the row as status
   * "error" rather than swallowing the session. `started` settles when the
   * session is ready; await it before prompting programmatically.
   */
  start(
    workspacePath: string,
    harness: HarnessDefinition,
  ): { taskId: string; started: Promise<void> };
  /**
   * Revive a restored session (MET-54): rebuild its runtime under the
   * original taskId and resume the harness-stored session via
   * `session/load` — history replays into the transcript and the task is
   * simply live again. Returns null when there's nothing to do (already
   * live, no restored row) or when revival is impossible (harness
   * definition gone → row flips to "unavailable"). The task is REGISTERED
   * synchronously, so callers may enqueue prompts immediately; they ride
   * the queue until the load completes — except while the harness rows are
   * still loading at startup, when revival waits for them (`started`
   * covers the wait) and the task registers once they have.
   */
  revive(taskId: string): { started: Promise<void> } | null;
  /**
   * The live AgentTask for an id, transparently reviving a restored
   * session first (MET-54): revival registers the task synchronously, so
   * the returned task accepts prompts immediately — they ride the queue
   * while session/load replays history. Undefined = the task doesn't exist
   * or can't be revived.
   */
  getOrRevive(taskId: string): AgentTask | undefined;
  /**
   * Run a failed turn again, on its own session and with what it was sent
   * with the first time — never a new session. A task whose process ended
   * restarts first (session/load), and the turn rides its queue. False when
   * the turn isn't a failed one of this task, or its session can't be
   * reached (no session to resume, or the harness lost it).
   */
  retryTurn(taskId: string, turnId: string): boolean;
  /**
   * A prompt for a task whose revival is waiting for the harness rows
   * (startup): its turn is recorded now, as any queued prompt's, and it
   * joins the task's queue once the task is live — or settles, cancelled
   * or failed, when the revival is called off or can't happen. Null when
   * no revival is waiting.
   */
  promptWhileReviving(
    taskId: string,
    text: string,
    options?: PromptOptions,
  ): { turnId: string; completed: Promise<TurnOutcome> } | null;
  /** Take a queued prompt back: the live task's, or one held for a
   *  revival. */
  removeQueuedPrompt(taskId: string, turnId: string): void;
  /**
   * Remove a session everywhere: live runtime (if any), transcript rows,
   * and the persisted row. The "unavailable" delete affordance; also the
   * building block for MET-55's per-task clear.
   */
  delete(taskId: string): Promise<void>;
  /**
   * The transcript's manual "refresh session" control: pull whatever the
   * harness's session store holds now — including turns appended by other
   * processes — back into the task. Live tasks re-sync in place
   * (session/close + session/load, see AgentTask.refreshFromHarness);
   * restored rows just revive, which IS a fresh load. Fire-and-forget like
   * the other UI entry points; failures land on the task row as status.
   */
  refresh(taskId: string): void;
  /**
   * Cancel the running turn and, if the agent hadn't responded yet, remove
   * its rows from the transcript — Escape-to-restore (MET-94). Resolves
   * true when the turn was forgotten (the caller should restore the prompt
   * into the composer); false when a response already existed and the
   * round stays as a plain cancelled turn.
   */
  cancelTurnAndForget(taskId: string): Promise<boolean>;
  /**
   * Switch one of a task's session settings (MET-81). A restored row
   * revives first (the switch waits for session/load, which re-advertises
   * the options), matching how prompts treat asleep sessions.
   */
  setConfigOption(
    taskId: string,
    optionId: string,
    value: string,
  ): Promise<ActionResult>;
  /** The chat's send (`AgentTask.steerOrPrompt`), reviving a restored
   *  session as `getOrRevive` does. Undefined = no live task to send to. */
  steerOrPrompt(
    taskId: string,
    text: string,
    options?: PromptExtras,
  ): { turnId: string; completed: Promise<TurnOutcome> } | undefined;
  /** The agent names a live task's session, once (`session_rename`). */
  rename(taskId: string, title: string): ActionResult;
  /** Sign a live task's harness in with its own login command, then retry
   *  the held prompt (MET-304), as `retryAfterSignIn` does. */
  logIn(taskId: string): Promise<ActionResult>;
  /** The user has signed in outside the session: retry the prompt the
   *  sign-in interrupted, on a process that reads the new login. */
  retryAfterSignIn(taskId: string): ActionResult;
  /** Set a live task's permissions to auto from one of its asks. */
  autoApprove(taskId: string): ActionResult;
  /**
   * Resolves once boot reconciliation has settled — i.e. the hydrated rows
   * have loaded and the ones that can never be revived have been deleted.
   *
   * Anything that reads "is there a row for this task?" as an answer about
   * the session must wait for this first; before it settles the collection
   * is either still loading or still holding rows that are about to go.
   * Settling is not a promise that the answer is COMPLETE — storage that
   * failed to load (or was recreated after corruption) leaves an empty
   * collection that looks exactly like a user with no sessions — so a
   * missing row may only be used for decisions that are cheap to get
   * wrong, never to destroy anything. Starts reconciliation if nothing has
   * yet. Failures are logged, never thrown: a task list that could not be
   * reconciled must not take app startup down.
   */
  whenReconciled(): Promise<void>;
  disposeWorkspace(workspacePath: string): Promise<void>;
  /**
   * Dispose every workspace's task manager at once — the web tunnel's
   * disconnect teardown. Losing the socket kills every agent on the
   * worker, so all live tasks go down together; each workspace's sessionful
   * rows demote to "restored" for revival on reconnect, exactly as a
   * per-workspace close does.
   */
  disposeAll(): Promise<void>;
}

export function createAgentRuntime(deps: AgentRuntimeDeps): AgentRuntime {
  const { store } = deps;
  const live = new Map<string, AgentTask>();
  const managers = new Map<string, TaskManager>();
  let reconciled: Promise<void> | null = null;
  /** Revivals waiting for the harness rows, by task: the workspace each
   *  is in (closing it calls them off), and the prompts sent meanwhile,
   *  recorded and held for the task. */
  const waiting = new Map<string, WaitingRevival>();

  const manager = (workspacePath: string) =>
    managers.get(workspaceKey(workspacePath));

  const managerFor = (workspacePath: string) => {
    // Registry key vs value: workspaceKey collapses Windows respellings
    // onto one manager, while the manager itself holds the native spelling
    // — it is the spawn cwd and the persisted task rows' workspacePath.
    const key = workspaceKey(workspacePath);
    let existing = managers.get(key);
    if (!existing) {
      existing = new TaskManager(deps, pathutil.normalize(workspacePath), live);
      managers.set(key, existing);
    }
    return existing;
  };

  /** The one place a task's spawn spec meets the platform transport. */
  const transportFactory = (task: AgentTask) => {
    if (MOCK_HARNESS_OFFERED && talksToMock(task.harness)) {
      return () =>
        createMockAgentTransport({
          taskId: task.taskId,
          host: {
            fs: deps.fs,
            filesOf: (workspacePath) => deps.services(workspacePath).files,
          },
        });
    }
    return ({ extraEnv }: { extraEnv: Record<string, string> }) =>
      deps.proc.createAgentTransport({
        taskId: task.taskId,
        harness: task.harness,
        workspacePath: task.workspacePath,
        extraEnv,
      });
  };

  /** A revival asked for before the harness rows loaded: it runs once
   *  they have, unless its workspace closed first, and then hands the task
   *  the prompts sent meanwhile — or settles them, when there's no task. */
  const waitForHarnesses = (
    taskId: string,
    row: AgentTaskRow,
    after?: Promise<unknown>,
    orNew = false,
  ): WaitingRevival => {
    const pending = waiting.get(taskId);
    if (pending) return pending;
    const entry: WaitingRevival = {
      revival: { started: Promise.resolve() },
      workspaceKey: workspaceKey(row.workspacePath),
      off: false,
      prompts: [],
    };
    const settle = () => {
      waiting.delete(taskId);
      handOver(taskId, entry);
    };
    entry.revival.started = deps.harnesses.ready().then(
      () => {
        const started = entry.off ? undefined : revive(taskId, after, orNew)?.started;
        settle();
        return started;
      },
      (error: unknown) => {
        settle();
        throw error;
      },
    );
    entry.revival.started.catch((error) => {
      console.warn("Agent session revival failed:", errorMessage(error));
    });
    waiting.set(taskId, entry);
    return entry;
  };

  const handOver = (taskId: string, entry: WaitingRevival) => {
    const task = live.get(taskId);
    for (const prompt of entry.prompts) {
      if (task) {
        void task
          .enqueuePrompt(prompt.turnId, prompt.text, prompt.options)
          .completed.then(prompt.resolve);
        continue;
      }
      settleHeldPrompt(
        taskId,
        prompt,
        entry.off
          ? { status: "cancelled" }
          : { status: "error", error: "agent task is not started" },
      );
    }
    if (entry.retry) task?.retryTurn(entry.retry);
  };

  /** A held prompt that will never run: its row to the outcome, its handle
   *  resolved, the settle announced — as a task settles a queued turn. */
  const settleHeldPrompt = (
    taskId: string,
    prompt: HeldPrompt,
    outcome: Extract<TurnOutcome, { status: "cancelled" | "error" }>,
  ) => {
    const at = Date.now();
    if (store.turns.get(prompt.turnId)) {
      store.turns.update(prompt.turnId, (draft) => {
        draft.status = outcome.status;
        draft.settledAt = at;
        if (outcome.status === "error") draft.error = outcome.error;
      });
    }
    prompt.resolve(outcome);
    deps.hooks.emit("agent:turn-settled", {
      taskId,
      turnId: prompt.turnId,
      status: outcome.status,
      at,
    });
  };

  const revive = (
    taskId: string,
    /** The runtime this replaces, closing (`AgentTask.start`). */
    after?: Promise<unknown>,
    /** A session the harness doesn't have starts over as a new one. */
    orNew = false,
  ): { started: Promise<void> } | null => {
    if (live.get(taskId)) return null;
    const row = store.tasks.get(taskId);
    if (!row || !isRevivable(row)) return null;
    // Until the harness rows have loaded, a custom entry reads as missing
    // and an edited built-in as stock: revive once they have.
    if (!deps.harnesses.isReady()) return waitForHarnesses(taskId, row, after, orNew).revival;
    // Read synchronously: revival registers the task in the same tick, so
    // a prompt can queue at once.
    const harness = deps.harnesses.harness(row.harnessId).definition();
    if (!harness) {
      store.tasks.update(taskId, (draft) => {
        draft.status = "unavailable";
        draft.updatedAt = Date.now();
      });
      return null;
    }
    const task = managerFor(row.workspacePath).adoptTask(
      taskId,
      harness,
      row.parentTaskId,
    );
    const started = task.start(transportFactory(task), {
      resumeSessionId: row.sessionId,
      orNew,
      after,
    });
    // Failure lands on the row as "unavailable"/"error" — callers may still
    // await.
    started.catch((error) => {
      console.warn("Agent session revival failed:", errorMessage(error));
    });
    return { started };
  };

  /**
   * Bring back a task whose process ended under it: a new runtime under
   * the same taskId resumes the session (session/load), and the prompts
   * that were waiting in the old one's queue wait in the new one's — their
   * senders' handles settle when they run. A session that can't be resumed
   * settles them as errors. After a sign-in, the interrupted turn runs
   * first (`retry`), and `orNew` starts a session the harness never saved
   * over as a new one.
   */
  const restart = (
    task: AgentTask,
    signIn?: { retry: QueuedPrompt; orNew: boolean },
  ): AgentTask | undefined => {
    const queue = task.handOverQueue();
    // The maps drop it at once; the new runtime starts once it has closed.
    const closing = managerFor(task.workspacePath).cancelTask(task.taskId);
    revive(task.taskId, closing, signIn?.orNew);
    const next = live.get(task.taskId);
    // Until the harness rows load, the revival waits, and they wait in it.
    const waitingRevival = next ? undefined : waiting.get(task.taskId);
    for (const { prompt, resolve } of queue) {
      const { turnId, text, ...extras } = prompt;
      if (next) {
        void next.enqueuePrompt(turnId, text, extras).completed.then(resolve);
      } else if (waitingRevival) {
        waitingRevival.prompts.push({ turnId, text, options: extras, resolve });
      } else {
        settleHeldPrompt(task.taskId, { turnId, text, resolve }, {
          status: "error",
          error: "agent task is not started",
        });
      }
    }
    if (signIn?.retry) {
      if (next) next.retryTurn(signIn.retry);
      else if (waitingRevival) waitingRevival.retry = signIn.retry;
    }
    return next;
  };

  /**
   * Retry the prompt a sign-in interrupted, once the user has signed in
   * outside the session (a login command, a terminal). The harness's
   * process read its login when it started and goes on using it, so a new
   * one takes the session over (`restart`) and the prompt runs there. A
   * session none of whose turns finished may never have been saved: one
   * the harness doesn't have starts over. One that had history and is gone
   * stays unavailable, its transcript kept.
   */
  const retryAfterSignIn = (task: AgentTask): void => {
    const row = store.tasks.get(task.taskId);
    if (!row || !isRevivable(row)) {
      task.retryHeldPrompt();
      return;
    }
    const retry = task.takeHeldPrompt();
    // Nothing held (a second click): nothing to restart for.
    if (!retry) return;
    const saved = store
      .turnsForTask(task.taskId)
      .some((turn) => turn.status === "completed");
    restart(task, { retry, orNew: !saved });
  };

  const getOrRevive: AgentRuntime["getOrRevive"] = (taskId) => {
    const task = live.get(taskId);
    if (task?.exited) return restart(task);
    if (task) return task;
    revive(taskId);
    return live.get(taskId);
  };

  /** A failed turn's prompt as its transcript holds it — for a turn this
   *  runtime didn't send (one from before a restart), whose extras are
   *  gone: its text, as the user sent it. */
  const promptOfTurn = (taskId: string, turnId: string): QueuedPrompt | undefined => {
    const entry = store
      .entriesForTask(taskId)
      .find((e) => e.turnId === turnId && e.type === "user");
    return entry?.type === "user" && entry.text !== undefined
      ? { turnId, text: entry.text }
      : undefined;
  };

  const disposeWorkspace = async (workspacePath: string) => {
    const key = workspaceKey(workspacePath);
    for (const pending of waiting.values()) {
      if (pending.workspaceKey === key) pending.off = true;
    }
    const existing = managers.get(key);
    managers.delete(key);
    await existing?.disposeAll();
    // Sessions outlive their runtimes: rows with a sessionId go back to
    // "restored" — the same live-but-unspawned state they'd have after a
    // restart — so closing/reopening a workspace (or a StrictMode remount)
    // never deletes anything. Rows that never got a session can't revive;
    // drop them. Both write through the storage-backed collection.
    for (const task of store.tasks.toArray) {
      if (workspaceKey(task.workspacePath) !== key) continue;
      if (task.sessionId) {
        store.tasks.update(task.taskId, (draft) => {
          draft.status = "restored";
          draft.authRequired = false;
        });
      } else {
        store.purgeTask(task.taskId);
      }
    }
  };

  return {
    task: (taskId) => live.get(taskId),
    manager,
    managerFor,
    start(workspacePath, harness) {
      const task = managerFor(workspacePath).createTask(harness);
      // start() inserts the task row synchronously before its first await.
      return {
        taskId: task.taskId,
        started: task.start(transportFactory(task)),
      };
    },
    revive,
    getOrRevive,
    retryTurn(taskId, turnId) {
      const turn = store.turns.get(turnId);
      if (turn?.taskId !== taskId || turn.status !== "error") return false;
      const prompt =
        live.get(taskId)?.failedPrompt(turnId) ?? promptOfTurn(taskId, turnId);
      if (!prompt) return false;
      const task = getOrRevive(taskId);
      if (task) return task.retryTurn(prompt);
      // Revival is waiting for the harness rows (startup): the turn waits
      // with it, as a prompt sent meanwhile does.
      const entry = waiting.get(taskId);
      if (!entry) return false;
      reopenTurn(store, deps.hooks, taskId, turnId);
      const { text, ...extras } = prompt;
      entry.prompts.unshift({ turnId, text, options: { ...extras, front: true }, resolve: () => {} });
      return true;
    },
    promptWhileReviving(taskId, text, options) {
      const entry = waiting.get(taskId);
      const row = store.tasks.get(taskId);
      if (!entry || !row) return null;
      const turnId = newTurnId();
      recordQueuedTurn(store, {
        taskId,
        sessionId: row.sessionId ?? null,
        turnId,
        text,
      });
      const completed = new Promise<TurnOutcome>((resolve) => {
        entry.prompts.push({ turnId, text, options, resolve });
      });
      return { turnId, completed };
    },
    removeQueuedPrompt(taskId, turnId) {
      const task = live.get(taskId);
      if (task) {
        task.removeQueuedPrompt(turnId);
        return;
      }
      const entry = waiting.get(taskId);
      const index = entry?.prompts.findIndex((p) => p.turnId === turnId) ?? -1;
      if (!entry || index === -1) return;
      const [prompt] = entry.prompts.splice(index, 1);
      for (const e of store.entriesForTask(taskId)) {
        if (e.turnId === turnId) store.entries.delete(e.id);
      }
      store.turns.delete(turnId);
      prompt.resolve({ status: "cancelled" });
      deps.hooks.emit("agent:turn-settled", {
        taskId,
        turnId,
        status: "cancelled",
        at: Date.now(),
      });
    },
    async delete(taskId) {
      const row = store.tasks.get(taskId);
      if (row) await manager(row.workspacePath)?.cancelTask(taskId);
      store.purgeTask(taskId);
    },
    refresh(taskId) {
      const task = live.get(taskId);
      if (task?.exited) {
        restart(task);
        return;
      }
      if (task) {
        void task.refreshFromHarness();
        return;
      }
      revive(taskId);
    },
    async cancelTurnAndForget(taskId) {
      return (await live.get(taskId)?.cancelAndForgetTurn()) ?? false;
    },
    async setConfigOption(taskId, optionId, value) {
      const revival = revive(taskId);
      if (revival) await revival.started.catch(() => {});
      const task = live.get(taskId);
      if (!task) return { ok: false, error: "agent task is not started" };
      return task.setConfigOption(optionId, value);
    },
    steerOrPrompt(taskId, text, options) {
      // Annotated: dead-code analysis (Fallow) can't follow the method to
      // AgentTask through `AgentRuntime["getOrRevive"]`.
      const task: AgentTask | undefined = getOrRevive(taskId);
      return task?.steerOrPrompt(text, options);
    },
    rename(taskId, title) {
      const task = live.get(taskId);
      if (!task) return { ok: false, error: "agent task is not started" };
      return task.rename(title);
    },
    async logIn(taskId) {
      const task = live.get(taskId);
      if (!task) return { ok: false, error: "agent task is not started" };
      const result = await task.logIn();
      if (result.ok) retryAfterSignIn(task);
      return result;
    },
    retryAfterSignIn(taskId) {
      const task = live.get(taskId);
      if (!task) return { ok: false, error: "agent task is not started" };
      retryAfterSignIn(task);
      return { ok: true };
    },
    autoApprove(taskId) {
      const task = live.get(taskId);
      if (!task) return { ok: false, error: "agent task is not started" };
      task.autoApprove();
      return { ok: true };
    },
    whenReconciled() {
      reconciled ??= store
        .reconcile((taskId) => live.get(taskId)?.currentStatus)
        .catch((error: unknown) => {
          console.warn("Agent task reconciliation failed:", error);
        });
      return reconciled;
    },
    disposeWorkspace,
    async disposeAll() {
      // Every workspace's, including revivals that have no manager yet.
      for (const pending of waiting.values()) pending.off = true;
      for (const workspacePath of [...managers.keys()]) {
        await disposeWorkspace(workspacePath);
      }
    },
  };
}
