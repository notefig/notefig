/**
 * The mock agent, whole: a scripted ACP agent, the scenarios it plays, and
 * the env-gated harness (VITE_AGENT_MOCK=1) that serves it through the
 * agent-transport seam in place of a spawned adapter process. The app runs
 * its REAL ACP client, agent service, collections and chat UI — only the
 * process on the far side of the transport is fake, which is exactly the
 * seam the AgentTransport interface promises (loopback is named there as
 * the test primitive). One file on purpose: agent + scenarios + wiring are
 * one protocol.
 *
 * Three consumers:
 *  - unit tests script `FakeAgent` directly per-assertion;
 *  - mock-mode app runs (and the tests/agent e2e specs) drive it with
 *    scenarios — `window.__mockAgent.configure({ scenario, options })`, or
 *    a prompt starting with `@@mock:{...json...}` typed straight into the
 *    composer (a one-turn override, handy for manual repros);
 *  - a dev build offers it as the "Mock" harness (./mock-mode.ts), next to
 *    the real ones. Its commands make it misbehave on cue — `/error`,
 *    `/flaky 2`, `/crash`, `/crash-idle`, `/hang`, `/auth`, `/rate-limit`,
 *    `/refusal`, `/max-tokens`, `/evict`, `/fail-start`, `/answer-early`
 *    (MISBEHAVIOURS below) — anywhere in a prompt, in either build; and
 *    `/propose`, `/propose-short`, `/propose-many 3` place agent proposals
 *    in the prompt widget's document with the real `place_widget`.
 *
 * PRODUCTION SAFETY: every harness entry point checks `MOCK_AGENT_MODE` or
 * `talksToMock` (./mock-mode.ts), which Vite statically evaluates to false
 * in a release build (same pattern as testing/shim-transport.ts), so this
 * dead-code-eliminates away.
 */
import { MOCK_AGENT_MODE } from "./mock-mode";
import { defineModule } from "@notefig/core";
import { createLoopbackPair } from "@notefig/agent";
import { AgentTransportError, decodeWidgetContextUri, type LoopbackTransport } from "@notefig/agent";
import type { AgentTransport, McpEndpoint } from "@notefig/agent";
import type { FileSystemSurface } from "@/adapters/platform-adapter.interface";
import type { WorkspaceFiles } from "@/modules/files";
import {
  contentWatchIdFor,
  handleContentFileSystemChange,
  handleMetadataFileSystemChange,
  metadataWatchIdFor,
} from "@/modules/files/file-sync";
import { calculateContentHash } from "@/utils/hash";
import {
  isAgentRecording,
  type AgentRecording,
  type RecordedEvent,
} from "@/components/debug-panel-recording";
import { agentStoreModule } from "./agent-collections";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

// ─── The scripted agent ─────────────────────────────────────────────────────

/** What the scripted agent reaches in the app: the disk, as a harness with
 *  its own tools writes it, and each workspace's files, whose watcher
 *  handler `notifyWatcher` drives. Handed in by the agent runtime. */
export interface MockAgentHost {
  fs: Pick<FileSystemSurface, "readFiles" | "writeFiles" | "moveFile" | "getMetadata">;
  filesOf(workspacePath: string): WorkspaceFiles;
}

/** `MockTurnContext.writeNatively`. */
async function writeNatively(
  host: MockAgentHost,
  path: string,
  content: string,
): Promise<void> {
  const written = await host.fs.writeFiles([{ path, content }]);
  if (written.failed.length > 0) throw new Error(written.failed[0].message);
}

/** `MockTurnContext.moveNatively`: the move on disk, then the watcher's
 *  rename event for it, as `mv` in a harness's shell reaches the app. */
async function moveNatively(
  host: MockAgentHost,
  workspacePath: string,
  from: string,
  to: string,
): Promise<void> {
  const moved = await host.fs.moveFile(from, to);
  if (!moved.ok) throw new Error(moved.error.message);
  await handleMetadataFileSystemChange(host.filesOf(workspacePath), host.fs, {
    watchId: metadataWatchIdFor(workspacePath),
    changes: [{ type: "renamed", path: to, oldPath: from, isDirectory: false }],
  });
}

/** `MockTurnContext.notifyWatcher`. */
async function notifyWatcher(
  host: MockAgentHost,
  workspacePath: string,
  path: string,
): Promise<void> {
  const { content } = (await host.fs.readFiles([path])).succeeded[0];
  await handleContentFileSystemChange(host.filesOf(workspacePath), host.fs, {
    watchId: contentWatchIdFor(workspacePath),
    changes: [{ path, content, contentHash: calculateContentHash(content) }],
  });
}

/** The slice of a transport the scripted agent drives (the agent side of a
 *  LoopbackTransport pair — or anything line-shaped). */
export type ScriptedAgentLineChannel = {
  send(line: string): void;
  onLine(callback: (line: string) => void): () => void;
};

/**
 * A scripted ACP agent: sits on the agent side of a LoopbackTransport pair
 * and answers the real client (ClientSideConnection driven by AgentTask).
 * Replaces a fake adapter process.
 */
export class FakeAgent {
  private nextId = 1;
  private pendingClientRequests = new Map<number, (result: Json) => void>();

  initializeResult: Json = {
    protocolVersion: 1,
    agentCapabilities: {},
    authMethods: [],
  };
  /** Captured `initialize` params (client capability assertions). */
  initializeParams: Json | null = null;
  newSessionResult: Json = { sessionId: "sess_test" };
  /** Captured `session/new` params (mcpServers pass-through assertions). */
  newSessionParams: Json | null = null;
  /** Sent as an `available_commands_update` right after `session/new`
   *  answers, before any turn — as Claude does. Null sends nothing. */
  commandsAfterNewSession: Json[] | null = null;
  /** Scripted `session/new`: defaults to returning {@link newSessionResult};
   *  throwing rejects the call, and a never-resolving promise hangs it (for
   *  startup-timeout tests). */
  onNewSession: (params: Json, agent: FakeAgent) => Promise<Json> = async () =>
    this.newSessionResult;
  /** Scripted turn behavior; may emit updates / request permission via `this`.
   *  The result is the prompt response (`usage`, `_meta` ride along). */
  onPrompt: (
    params: Json,
    agent: FakeAgent,
  ) => Promise<{ stopReason: string; usage?: Json; _meta?: Json }> = async () => ({
    stopReason: "end_turn",
  });
  /** Scripted `authenticate` behavior; throwing rejects the call. */
  onAuthenticate: (params: Json, agent: FakeAgent) => Promise<Json> =
    async () => ({});
  /** Captured `session/load` params (revival assertions). */
  loadSessionParams: Json | null = null;
  /** Scripted `session/load`: emit replay updates via `this` before
   *  returning; throwing rejects the call (evicted session). */
  onLoadSession: (params: Json, agent: FakeAgent) => Promise<Json> =
    async () => ({});
  /** Captured `session/close` params (refresh re-sync assertions). */
  closeSessionParams: Json | null = null;
  /** Scripted `session/close`; throwing rejects it, which callers treat
   *  as "close unsupported". */
  onCloseSession: (params: Json, agent: FakeAgent) => Promise<Json> =
    async () => ({});
  /** Captured `session/delete` params (the catalog probe cleaning up). */
  deleteSessionParams: Json | null = null;
  /** `session/cancel` notification hook (the harness aborts its scenario). */
  onCancel: (params: Json, agent: FakeAgent) => void = () => {};
  /** Advertise the steering convention (`_session/steering`) at
   *  initialize, and take it. Off, the method is unknown, as on a harness
   *  without it. */
  steering = false;
  /** `session/prompt` calls not yet answered: a steer lands only while one
   *  runs. */
  private promptsInFlight = 0;
  /** Steers delivered but not yet read by the running turn (`nextSteer`). */
  private steerBacklog: Json[] = [];
  private steerWaiters: ((params: Json) => void)[] = [];
  /** Scripted `_session/steering`: by default, delivered into the running
   *  turn (read with `nextSteer`) while a prompt runs, and turned back as
   *  `promptRequired` when none does — claude-agent-acp's behaviour under
   *  `idleBehavior: "promptRequired"`. Throwing rejects the call. */
  onSteer: (params: Json, agent: FakeAgent) => Promise<Json> = async (params) => {
    if (this.promptsInFlight === 0) {
      return { outcome: "promptRequired", reason: "noRunningTurn" };
    }
    const waiter = this.steerWaiters.shift();
    if (waiter) waiter(params);
    else this.steerBacklog.push(params);
    return { outcome: "injected" };
  };
  /** Captured params of the last `session/set_mode` / `session/set_model`
   *  / `session/set_config_option` call, keyed by method (MET-81). */
  setParams = new Map<string, Json>();
  /** Scripted `session/set_mode`: defaults to echoing a `current_mode_update`
   *  the way claude-code-acp does; throwing rejects the call. */
  onSetMode: (params: Json, agent: FakeAgent) => Promise<Json> = async (
    params,
  ) => {
    this.update(params.sessionId, {
      sessionUpdate: "current_mode_update",
      currentModeId: params.modeId,
    });
    return {};
  };
  /** Scripted `session/set_model` (unstable 0.x surface); throwing rejects. */
  onSetModel: (params: Json, agent: FakeAgent) => Promise<Json> =
    async () => ({});
  /** Scripted `session/set_config_option`: must answer the full option
   *  list; the default reflects the chosen value into what session/new
   *  advertised. Throwing rejects the call. */
  onSetConfigOption: (params: Json, agent: FakeAgent) => Promise<Json> = async (
    params,
  ) => ({
    configOptions: (this.newSessionResult?.configOptions ?? []).map(
      (option: Json) =>
        option.id === params.configId
          ? { ...option, currentValue: params.value }
          : option,
    ),
  });

  constructor(private readonly transport: ScriptedAgentLineChannel) {
    transport.onLine((line) => void this.handle(JSON.parse(line)));
  }

  private sendRaw(obj: Json): void {
    this.transport.send(JSON.stringify(obj));
  }

  respond(id: number, result: Json): void {
    this.sendRaw({ jsonrpc: "2.0", id, result });
  }

  respondError(id: number, code: number, message: string): void {
    this.sendRaw({ jsonrpc: "2.0", id, error: { code, message } });
  }

  notify(method: string, params: Json): void {
    this.sendRaw({ jsonrpc: "2.0", method, params });
  }

  /** Emit a session/update notification to the client. */
  update(sessionId: string, update: Json): void {
    this.notify("session/update", { sessionId, update });
  }

  /** The next message steered into the running turn (its `_session/steering`
   *  params), or null when none arrives within `timeoutMs`. */
  nextSteer(timeoutMs = Infinity): Promise<Json | null> {
    const ready = this.steerBacklog.shift();
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve) => {
      const waiter = (params: Json) => {
        clearTimeout(timer);
        resolve(params);
      };
      const timer =
        timeoutMs === Infinity
          ? undefined
          : setTimeout(() => {
              this.steerWaiters = this.steerWaiters.filter((w) => w !== waiter);
              resolve(null);
            }, timeoutMs);
      this.steerWaiters.push(waiter);
    });
  }

  /** Send a request to the client (fs/*, request_permission) and await its reply. */
  request(method: string, params: Json): Promise<Json> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pendingClientRequests.set(id, resolve);
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** Run a scripted handler and respond with its result, or map a throw to
   *  a JSON-RPC error under the given code (a hung promise hangs the call —
   *  that's how startup-timeout tests script a silent adapter). */
  private async answer(
    id: number,
    errorCode: number,
    run: () => Promise<Json>,
  ): Promise<void> {
    try {
      this.respond(id, await run());
    } catch (error) {
      this.respondError(
        id,
        errorCode,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async newSession(id: number, params: Json): Promise<void> {
    this.newSessionParams = params;
    let session: Json = null;
    await this.answer(id, -32603, async () => (session = await this.onNewSession(params, this)));
    // Only for a session that was opened, under the id it was given.
    if (this.commandsAfterNewSession && session) {
      this.update(session.sessionId as string, {
        sessionUpdate: "available_commands_update",
        availableCommands: this.commandsAfterNewSession,
      });
    }
  }

  /** A response to one of our client-directed requests (no method
   *  field): hand it to whoever asked. False when `msg` is none. */
  private handleClientResponse(msg: Json): boolean {
    if (msg.method !== undefined || msg.id === undefined) return false;
    const cb = this.pendingClientRequests.get(msg.id);
    if (cb) {
      this.pendingClientRequests.delete(msg.id);
      cb(msg.result);
    }
    return true;
  }

  private async handle(msg: Json): Promise<void> {
    if (this.handleClientResponse(msg)) return;

    const { id, method, params } = msg;
    switch (method) {
      case "initialize":
        this.initializeParams = params;
        return this.respond(id, this.initializeAnswer());
      case "session/new":
        return this.newSession(id, params);
      case "session/load":
        this.loadSessionParams = params;
        return this.answer(id, -32603, () => this.onLoadSession(params, this));
      case "session/close":
      case "session/delete":
        return this.endSession(id, method, params);
      case "authenticate":
        return this.answer(id, -32000, () => this.onAuthenticate(params, this));
      case "session/prompt":
        return this.runPrompt(id, params);
      case "_session/steering":
        return this.steer(id, params);
      case "session/cancel":
        this.onCancel(params, this);
        return; // notification, no response
      default:
        if (this.handleSessionSetting(id, method, params)) return;
        if (id !== undefined) this.respondError(id, -32601, "not implemented");
    }
  }

  /** What `initialize` answers: the scripted result, steering advertised
   *  on top when on. */
  private initializeAnswer(): Json {
    if (!this.steering) return this.initializeResult;
    return {
      ...this.initializeResult,
      _meta: { ...this.initializeResult._meta, steering: { supported: true } },
    };
  }

  /** `session/prompt`: the scripted turn, counted while it runs. */
  private async runPrompt(id: number, params: Json): Promise<void> {
    this.promptsInFlight++;
    try {
      await this.answer(id, -32000, () => this.onPrompt(params, this));
    } finally {
      this.promptsInFlight--;
    }
  }

  /** `_session/steering`: scripted when steering is on, unknown when off. */
  private steer(id: number, params: Json): Promise<void> | void {
    if (!this.steering) return this.respondError(id, -32601, "not implemented");
    return this.answer(id, -32603, () => this.onSteer(params, this));
  }

  /** `session/close` (scripted) and `session/delete` (always succeeds):
   *  capture the params, answer. */
  private async endSession(id: number, method: string, params: Json) {
    if (method === "session/delete") {
      this.deleteSessionParams = params;
      return this.respond(id, {});
    }
    this.closeSessionParams = params;
    return this.answer(id, -32601, () => this.onCloseSession(params, this));
  }

  /** The three session-setting methods (MET-81): capture the params, answer
   *  from the scripted hook. False when `method` is none of them. */
  private handleSessionSetting(id: number, method: string, params: Json) {
    const hooks: Record<string, (p: Json, a: FakeAgent) => Promise<Json>> = {
      "session/set_mode": this.onSetMode,
      "session/set_model": this.onSetModel,
      "session/set_config_option": this.onSetConfigOption,
    };
    const hook = hooks[method];
    if (!hook) return false;
    this.setParams.set(method, params);
    this.answer(id, -32000, () => hook.call(this, params, this));
    return true;
  }
}

// ─── Scenarios ──────────────────────────────────────────────────────────────

/** What a scenario gets to work with for one `session/prompt` turn. */
export type MockTurnContext = {
  sessionId: string;
  /** The app task this agent serves (the key the recorder / MCP loopback
   *  use); "" for a bare FakeAgent outside the harness. */
  taskId: string;
  /** The `cwd` the app passed on session/new — the live workspace path. */
  workspacePath: string;
  /** Concatenated text blocks of the prompt that started this turn. */
  promptText: string;
  /** The prompt's content blocks verbatim (text + resource_link parts). */
  prompt: Json[];
  /** Emit one `session/update` notification to the client. */
  emit: (update: Json) => void;
  /** Abort-aware delay; 0 still yields a macrotask so the UI breathes. */
  sleep: (ms: number) => Promise<void>;
  /** Send a client-directed request (fs/*, request_permission) and await
   *  the reply — the write half is how rewrite scenarios reach
   *  writeWorkspaceTextFile through the real client, same as an adapter. */
  request: (method: string, params: Json) => Promise<Json>;
  /**
   * Call the app's own MCP tool server the way a harness does — a JSON-RPC
   * request over the task's (loopback) McpEndpoint, answered by the real
   * handler with the real tools (widget_respond, workspace_read_document…).
   * `mcp.call("tools/call", { name, arguments })` is the common form.
   */
  mcp: { call: (method: string, params: Json) => Promise<Json> };
  /**
   * Write a file the way a harness with its own tools does (Claude Code):
   * straight to disk, not through the client. The app hears nothing until
   * `notifyWatcher` — the browser test build has no watcher, so the
   * scenario decides when the OS would have reported the change.
   */
  writeNatively: (path: string, content: string) => Promise<void>;
  /** Deliver a watcher event for `path` through the app's real handler. */
  notifyWatcher: (path: string) => Promise<void>;
  /** Move a file the way a harness's shell does (`mv`): on disk, then the
   *  watcher's rename event through the app's real handler. */
  moveNatively: (from: string, to: string) => Promise<void>;
  /** Fires on `session/cancel`; scenarios should return promptly after. */
  signal: AbortSignal;
  /** The next message steered into this turn (its text), or null when none
   *  arrives within `timeoutMs` or the turn is cancelled first. */
  nextSteer: (timeoutMs: number) => Promise<string | null>;
  /** End the agent's "process": the transport closes with this reason, as
   *  a harness that crashed or was killed closes its pipe. */
  exit: (reason: string) => void;
};

/** A scenario plays one turn; the resolved stopReason answers the prompt. */
export type MockScenario = (
  ctx: MockTurnContext,
) => Promise<{ stopReason: string; usage?: Json; _meta?: Json } | void>;

export type MockScenarioFactory = (options: Json) => MockScenario;

export type LongTranscriptOptions = {
  /** Sections to stream; each is ~a thought + tool call + markdown message. */
  sections?: number;
  /** Characters per agent_message_chunk. */
  chunkSize?: number;
  /** Delay between chunks (0 = macrotask yield only — as fast as possible). */
  delayMs?: number;
  /** Every n-th section opens with a streamed thought run. */
  thoughtEvery?: number;
  /** Every n-th section emits a plan update. */
  planEvery?: number;
  /** Every n-th tool call carries a file diff instead of text output. */
  diffEvery?: number;
  /** Markdown blocks per assistant message. */
  blocksPerMessage?: number;
  /**
   * Uniquifies every generated string. Distinct labels defeat the rendered-
   * HTML cache in ui/markdown.tsx, so repeat runs measure real worker
   * renders, not cache hits.
   */
  seedLabel?: string;
};

/** Markdown block templates covering the elements the chat renders (n is a
 *  unique counter, s the seed label — every instantiation is distinct text). */
const MARKDOWN_BLOCKS: Array<(n: number, s: string) => string> = [
  (n, s) => `## Findings for pass ${n} (${s})\n`,
  (n) =>
    `The refactor in step ${n} touches **three modules** and keeps the ` +
    `public API stable. The \`resolveWorkspacePath\` helper now returns a ` +
    `*discriminated union*, which callers narrow before use — see the ` +
    `[design notes](https://example.com/notes/${n}) for the full rationale.\n`,
  (n) =>
    `\`\`\`ts\nexport function migrate${n}(rows: Row[]): Row[] {\n` +
    `  return rows\n    .filter((row) => row.status !== "deleted")\n` +
    `    .map((row) => ({ ...row, version: ${n}, checkedAt: Date.now() }));\n}\n\`\`\`\n`,
  (n) =>
    `| File | Status | Lines |\n| --- | --- | --- |\n` +
    `| src/module-${n}.ts | changed | +${(n * 7) % 90} |\n` +
    `| src/module-${n}.test.ts | added | +${(n * 13) % 120} |\n` +
    `| docs/notes-${n}.md | removed | -${(n * 3) % 40} |\n`,
  (n) =>
    `1. Load the fixture set ${n}\n2. Run the migration\n` +
    `   - verify the checksum\n   - verify row counts\n3. Diff the output\n`,
  (n) =>
    `> Note ${n}: the watcher coalesces events per path, so a rename can ` +
    `arrive as delete+create — handle both orders.\n`,
  (n) =>
    `- [x] parse the manifest ${n}\n- [x] resolve dependencies\n` +
    `- [ ] emit the lockfile\n`,
  (n) =>
    `Long identifier stress: \`averyLongUnbrokenIdentifierName${n}ThatMustWrapInsideTheBubbleWithoutPushingThePageWide\` ` +
    `and a bare URL https://example.com/deep/path/segment-${n}/with-quite-a-few/segments?query=${n}\n`,
  (n) =>
    `\`\`\`python\ndef check_${n}(items):\n    seen = set()\n` +
    `    for item in items:\n        if item.key in seen:\n` +
    `            raise ValueError(f"dup {item.key}")\n        seen.add(item.key)\n\`\`\`\n`,
  () => `---\n`,
];

function markdownMessage(
  section: number,
  blocks: number,
  seed: string,
): string {
  const parts: string[] = [];
  for (let b = 0; b < blocks; b++) {
    const template =
      MARKDOWN_BLOCKS[(section * 3 + b) % MARKDOWN_BLOCKS.length];
    parts.push(template(section * 100 + b, seed));
  }
  return parts.join("\n");
}

const THOUGHT_TEXT = (n: number, s: string) =>
  `Considering approach ${n} (${s}): the transcript grows monotonically, so ` +
  `the collection index stays warm; the interesting cost is the re-render ` +
  `path per streamed chunk. Weighing windowing against virtualization before ` +
  `touching the scroller primitive.`;

/**
 * The long-history workload: streams `sections` rounds of thought → tool
 * call (pending → in_progress → completed) → markdown message, with
 * periodic plans and diff-bearing tools — the element mix a real long
 * session accumulates, at a configurable pace.
 */
export function longTranscript(
  options: LongTranscriptOptions = {},
): MockScenario {
  const {
    sections = 40,
    chunkSize = 120,
    delayMs = 0,
    thoughtEvery = 2,
    planEvery = 8,
    diffEvery = 5,
    blocksPerMessage = 4,
    seedLabel = "seed",
  } = options;

  return async ({ sessionId, emit, sleep, signal }) => {
    const streamText = async (
      kind: "agent_message_chunk" | "agent_thought_chunk",
      text: string,
    ) => {
      for (let at = 0; at < text.length; at += chunkSize) {
        if (signal.aborted) return;
        emit({
          sessionUpdate: kind,
          content: { type: "text", text: text.slice(at, at + chunkSize) },
        });
        await sleep(delayMs);
      }
    };

    for (let section = 0; section < sections; section++) {
      if (signal.aborted) return { stopReason: "cancelled" };

      if (section % thoughtEvery === 0) {
        await streamText(
          "agent_thought_chunk",
          THOUGHT_TEXT(section, seedLabel),
        );
      }

      const toolCallId = `mock_tool_${seedLabel}_${section}`;
      const withDiff = section % diffEvery === 0;
      const path = `src/generated/file-${section}.ts`;
      emit({
        sessionUpdate: "tool_call",
        toolCallId,
        title: withDiff ? "edit_file" : "run_command",
        kind: withDiff ? "edit" : "execute",
        status: "pending",
        rawInput: withDiff
          ? { path }
          : { command: `rg --stats "pattern-${section}" src/ --glob '*.ts'` },
      });
      await sleep(delayMs);
      emit({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
      });
      await sleep(delayMs);
      emit({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: withDiff
          ? [
              {
                type: "diff",
                path,
                oldText: `export const value = ${section};\n`,
                newText:
                  `export const value = ${section + 1};\n` +
                  `export const label = "${seedLabel}-${section}";\n` +
                  `export const checked = true;\n`,
              },
            ]
          : [
              {
                type: "content",
                content: {
                  type: "text",
                  text:
                    `${(section * 17) % 300} matches\n` +
                    `${(section * 5) % 40} files contained matches\n` +
                    `elapsed: 0.0${section % 9}s`,
                },
              },
            ],
      });

      if (section % planEvery === 0) {
        emit({
          sessionUpdate: "plan",
          entries: Array.from({ length: 4 }, (_, i) => ({
            content: `Step ${i + 1} of pass ${section} (${seedLabel})`,
            priority: "medium",
            status: i < 2 ? "completed" : i === 2 ? "in_progress" : "pending",
          })),
        });
      }

      await streamText(
        "agent_message_chunk",
        markdownMessage(section, blocksPerMessage, seedLabel),
      );
    }
    return { stopReason: "end_turn" };
  };
}

export type SteerableOptions = {
  /** Chunks of the first message streamed before waiting for a steer. */
  chunks?: number;
  /** Delay between chunks. */
  delayMs?: number;
  /** How long the turn waits for a steer before it ends on its own. */
  waitMs?: number;
};

let steerableMessages = 0;

/**
 * A turn that can be steered, shaped after claude-agent-acp (MET-311
 * probe): one message streams; a steer that lands is followed by a late
 * chunk of that same message (the interrupted generation's tail, under its
 * `messageId`), then the reply to the steer as a new message. Without a
 * steer within `waitMs`, the turn ends after its first message.
 */
export function steerable(options: SteerableOptions = {}): MockScenario {
  const { chunks = 4, delayMs = 40, waitMs = 3_000 } = options;
  return async ({ emit, sleep, signal, nextSteer }) => {
    const first = `mock_msg_${++steerableMessages}`;
    const say = (messageId: string, text: string) =>
      emit({
        sessionUpdate: "agent_message_chunk",
        messageId,
        content: { type: "text", text },
      });
    for (let part = 1; part <= chunks && !signal.aborted; part++) {
      say(first, `Working on part ${part}. `);
      await sleep(delayMs);
    }
    const steered = await nextSteer(waitMs);
    if (steered === null || signal.aborted) return;
    say(first, "(interrupted)");
    await sleep(delayMs);
    say(`mock_msg_${++steerableMessages}`, `Steered: ${steered}`);
    return { stopReason: "end_turn" };
  };
}

/** The mock model's context window. */
const MOCK_CONTEXT_WINDOW = 200_000;

/** Each mock session's running usage, as a harness would keep it. */
const echoMeters = new Map<string, { context: number; cost: number }>();

/** Default scenario: a short streamed echo — enough to see the loop work.
 *  Reports usage the way real harnesses do: a `usage_update` with the
 *  context fill and the session-running cost, then per-turn tokens on the
 *  prompt response. */
export function echo(): MockScenario {
  return async ({ sessionId, promptText, emit, sleep, signal }) => {
    const reply = `You said:\n\n> ${promptText || "(nothing)"}\n\nMock harness reporting in.`;
    for (let at = 0; at < reply.length && !signal.aborted; at += 24) {
      emit({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: reply.slice(at, at + 24) },
      });
      await sleep(10);
    }
    // A scenario is built per prompt; the running totals are the session's.
    const meter = echoMeters.get(sessionId) ?? { context: 12_000, cost: 0 };
    const input = 40 + promptText.length;
    const output = Math.ceil(reply.length / 4);
    meter.context += input + output;
    meter.cost += (input * 3 + output * 15) / 1_000_000 + 0.002;
    echoMeters.set(sessionId, meter);
    const context = meter.context;
    emit({
      sessionUpdate: "usage_update",
      used: context,
      size: MOCK_CONTEXT_WINDOW,
      cost: { amount: meter.cost, currency: "USD" },
      // Account limits in Claude's shape, so the limits path runs too.
      _meta: {
        "_claude/rateLimit": {
          status: "allowed",
          isUsingOverage: false,
          unifiedWindows: {
            five_hour: { utilization: 0.42, resetsAt: Math.floor(Date.now() / 1000) + 7_200 },
            seven_day: { utilization: 0.18, resetsAt: Math.floor(Date.now() / 1000) + 259_200 },
          },
        },
      },
    });
    return {
      stopReason: "end_turn",
      usage: {
        inputTokens: input,
        outputTokens: output,
        cachedReadTokens: context - input - output,
        totalTokens: context,
      },
    };
  };
}

// ─── Misbehaviour: the ways a harness fails ─────────────────────────────────

/** How many times each prompt was tried in a session — what `/flaky` and
 *  `/auth` count, across a retry and across the session's revival (a new
 *  FakeAgent, as a respawned adapter is a new process). */
const attempts = new Map<string, number>();

/** By task: a retry on a session started over is still the same ask. */
function attempt({ taskId, sessionId, promptText }: MockTurnContext): number {
  const key = `${taskId || sessionId}\u0000${promptText}`;
  const count = (attempts.get(key) ?? 0) + 1;
  attempts.set(key, count);
  return count;
}

/** Sessions whose next `session/load` fails: the harness lost them. */
const evictedSessions = new Set<string>();
/** Whether the next `session/new` fails. */
let failNextNewSession = false;

/** Stream `text` as the agent's message, a few characters at a time. */
async function say({ emit, sleep, signal }: MockTurnContext, text: string) {
  for (let at = 0; at < text.length && !signal.aborted; at += 24) {
    emit({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: text.slice(at, at + 24) },
    });
    await sleep(10);
  }
}

/** A JSON-RPC error the prompt is answered with, as a harness reports an
 *  API failure: the process lives on, the turn fails. */
function fail(message: string): never {
  throw new Error(message);
}

/** The first `failures` tries of a prompt fail; the next one answers. */
function flaky(options: Json): MockScenario {
  const failures = Number(options?.failures ?? 1);
  return async (ctx) => {
    const tried = attempt(ctx);
    if (tried <= failures) {
      await say(ctx, `Attempt ${tried}… `);
      fail(`Overloaded (mock): attempt ${tried} of ${failures + 1} failed`);
    }
    return echo()(ctx);
  };
}

/** What `/permission` asks to do, in turn: a short command, a long one
 *  (to see how it wraps), a read, then an edit — which the app answers
 *  itself, as it does every Claude edit: granted once it holds the file
 *  (agent-service), so it never reaches the user. */
const ASKS: { title: string; kind: string; rawInput: Json }[] = [
  { title: "npm test", kind: "execute", rawInput: { command: "npm test" } },
  {
    title: "git grep | xargs sed",
    kind: "execute",
    rawInput: {
      command: `git grep -l "formatTimeAgoShort" | xargs sed -i '' 's/formatTimeAgoShort/formatShortAge/g' && git grep -n "formatShortAge" | wc -l; cd packages/desktop && npx tsc --noEmit -p . 2>&1 | tail -5`,
    },
  },
  { title: "Read package.json", kind: "read", rawInput: { file_path: "package.json" } },
  {
    title: "Edit README.md",
    kind: "edit",
    rawInput: { file_path: "README.md", old_string: "Notes.", new_string: "Notes, edited." },
  },
];

/** The choices Claude offers on an ask. */
const ASK_OPTIONS: Json[] = [
  { optionId: "allow_always", name: "Always Allow", kind: "allow_always" },
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

/**
 * Ask before each of `count` tools, one after another, as a harness does
 * mid-turn: the tool shows pending, the ask goes to the client, and the
 * tool runs or fails on the answer. Stops at a cancel.
 */
function asking(
  options: Json,
  { delayMs = 0, choices = ASK_OPTIONS }: { delayMs?: number; choices?: Json[] } = {},
): MockScenario {
  const count = Math.max(1, Number(options?.failures ?? 1));
  return async (ctx) => {
    await say(ctx, "Let me take a look. ");
    await ctx.sleep(delayMs);
    for (let index = 0; index < count && !ctx.signal.aborted; index++) {
      const ask = ASKS[index % ASKS.length]!;
      const toolCallId = `mock_ask_${Date.now().toString(36)}_${index}`;
      ctx.emit({ sessionUpdate: "tool_call", toolCallId, ...ask, status: "pending" });
      const { outcome } = await ctx.request("session/request_permission", {
        sessionId: ctx.sessionId,
        toolCall: { toolCallId, ...ask },
        options: choices,
      });
      if (outcome?.outcome === "cancelled") return { stopReason: "cancelled" };
      const chosen = choices.find((choice) => choice.optionId === outcome?.optionId);
      const allowed = String(chosen?.kind ?? "").startsWith("allow");
      ctx.emit({ sessionUpdate: "tool_call_update", toolCallId, status: allowed ? "completed" : "failed" });
      await say(ctx, allowed ? `Done: ${ask.title}. ` : `Skipped, as asked: ${ask.title}. `);
    }
    return { stopReason: ctx.signal.aborted ? "cancelled" : "end_turn" };
  };
}

// ─── Proposals: agent widgets, placed with the real tool ────────────────────

/** A proposal with every field type, long labels and a long description:
 *  the one to look at. */
const FULL_PROPOSAL: Json = {
  title: "Create a Triage ticket in MET: proposals look cramped",
  action: "Create ticket",
  fields: [
    { label: "Title", value: "Proposal widgets: labels cut off and values hard to read on narrow editors" },
    { label: "Team and project it belongs to", value: "Metrists · Notefig Roadmap" },
    {
      label: "Description",
      type: "markdown",
      value:
        "## What happened\n\nWhile reviewing a proposal the agent placed for a **triage** ticket:\n\n" +
        "- field titles were cut off after a few words\n- the description read as a dense grey block\n" +
        "- the values were hard to tell apart from the labels\n\n## Expected\n\nLabels wrap, values read like the document's text.",
    },
    { label: "Labels", type: "tags", value: ["Feedback", "Improvement", "UI"] },
    { label: "Priority", type: "scale", steps: ["None", "Low", "Medium", "High", "Urgent"], value: "Medium" },
    { label: "Estimate", type: "number", value: 2, unit: "pts" },
  ],
};

/** The least a proposal holds: one field, no summary, the default answer. */
const SHORT_PROPOSAL: Json = { title: "Rename the session", fields: [{ label: "Name", value: "Release prep" }] };

/** The document the prompt was sent from: its prompt widget's context
 *  link, or, for an empty document (whose prompt carries no link), the
 *  line naming it. Null for a prompt sent from the chat. */
function promptDocument(ctx: MockTurnContext): string | null {
  for (const block of ctx.prompt) {
    const path = typeof block?.uri === "string" ? decodeWidgetContextUri(block.uri)?.path : undefined;
    if (path) return path;
  }
  return /^(\S+) is currently empty\./.exec(ctx.promptText)?.[1] ?? null;
}

/** Place each proposal in the prompt's document with the app's own
 *  `place_widget`, as an agent does, the tool call in the transcript. */
function proposing(proposals: Json[]): MockScenario {
  return async (ctx) => {
    const path = promptDocument(ctx);
    if (!path) {
      await say(ctx, "Send this from a prompt widget in a document: the proposal goes in that document.");
      return { stopReason: "end_turn" };
    }
    await say(ctx, "Here is what I'd do; nothing happens until you accept. ");
    for (const [index, data] of proposals.entries()) {
      if (ctx.signal.aborted) return { stopReason: "cancelled" };
      const args = { path, kind: "proposal", data };
      const toolCallId = `mock_propose_${Date.now().toString(36)}_${index}`;
      ctx.emit({ sessionUpdate: "tool_call", toolCallId, title: "place_widget", kind: "other", status: "pending", rawInput: args });
      const result = await ctx.mcp
        .call("tools/call", { name: "place_widget", arguments: args })
        .catch((error: unknown) => ({ isError: true, content: String(error) }) as Json);
      const failed = result?.isError === true;
      ctx.emit({ sessionUpdate: "tool_call_update", toolCallId, status: failed ? "failed" : "completed" });
      if (failed) await say(ctx, `place_widget refused it: ${JSON.stringify(result?.content ?? result)} `);
    }
    return { stopReason: ctx.signal.aborted ? "cancelled" : "end_turn" };
  };
}

const MISBEHAVIOURS: Record<string, { description: string; hint?: string; play: MockScenarioFactory }> = {
  propose: {
    description: "Place a proposal in this document: every field type, long labels",
    play: () => proposing([FULL_PROPOSAL]),
  },
  "propose-short": {
    description: "Place the least a proposal holds: one field, no summary",
    play: () => proposing([SHORT_PROPOSAL]),
  },
  "propose-many": {
    description: "Place N proposals in this document, one after another",
    hint: "number of proposals (default 3)",
    // The command's number rides as `failures`, as every scenario's does.
    play: (options) =>
      proposing(
        Array.from({ length: Math.min(12, Math.max(1, Number(options?.failures ?? 3))) }, (_, index) => ({
          ...(index % 2 ? SHORT_PROPOSAL : FULL_PROPOSAL),
          title: `${index % 2 ? "Rename the session" : "Create a Triage ticket in MET"} (${index + 1})`,
        })),
      ),
  },
  error: {
    description: "Fail the turn with an API error; the agent stays up",
    play: () => async (ctx) => {
      await say(ctx, "Working on it… ");
      fail("Overloaded (mock): the API is busy, try again");
    },
  },
  flaky: {
    description: "Fail this prompt the first N times, then answer it",
    hint: "number of failures (default 1)",
    play: flaky,
  },
  crash: {
    description: "Exit the agent's process mid-turn, the first N times",
    hint: "times to crash (default 1)",
    play: (options) => async (ctx) => {
      if (attempt(ctx) > Number(options?.failures ?? 1)) return echo()(ctx);
      await say(ctx, "Starting… ");
      ctx.exit("agent process exited (code 1)");
    },
  },
  "crash-idle": {
    description: "Answer, then exit the agent's process while idle",
    play: () => async (ctx) => {
      const result = await echo()(ctx);
      setTimeout(() => ctx.exit("agent process exited (code 1)"), 200);
      return result;
    },
  },
  hang: {
    description: "Never finish the turn, until it is stopped",
    play: () => async (ctx) => {
      await say(ctx, "Thinking… ");
      if (!ctx.signal.aborted) {
        await new Promise((resolve) =>
          ctx.signal.addEventListener("abort", resolve, { once: true }),
        );
      }
      return { stopReason: "cancelled" };
    },
  },
  "answer-early": {
    description: "Answer the widget, then keep working for a few seconds",
    play: () => async (ctx) => {
      ctx.emit({
        sessionUpdate: "tool_call",
        toolCallId: `mock_respond_${Date.now().toString(36)}`,
        title: "widget_respond",
        status: "completed",
        rawInput: { kind: "answer", markdown: "Here is the answer. Still tidying up…" },
      });
      await ctx.sleep(6_000);
      await say(ctx, "All tidied up.");
    },
  },
  auth: {
    description: "Ask for a sign-in once; the retry after it answers",
    play: () => async (ctx) => {
      if (attempt(ctx) === 1) fail("Authentication required");
      return echo()(ctx);
    },
  },
  "rate-limit": {
    description: "Fail the turn on a usage limit",
    play: () => async (ctx) => {
      const resetsAt = Math.floor(Date.now() / 1000) + 3_600;
      ctx.emit({
        sessionUpdate: "usage_update",
        used: 12_000,
        size: 200_000,
        _meta: {
          "_claude/rateLimit": {
            status: "rejected",
            isUsingOverage: false,
            unifiedWindows: { five_hour: { utilization: 1, resetsAt } },
          },
        },
      });
      fail("Claude AI usage limit reached (mock)");
    },
  },
  permission: {
    description: "Ask before running a tool, N tools in a row; the turn waits on each answer",
    hint: "number of asks (default 1)",
    play: (options) => asking(options),
  },
  "permission-later": {
    description: "Ask in 5 seconds: time to leave the chat and see the ask find you",
    hint: "number of asks (default 1)",
    play: (options) => asking(options, { delayMs: 5_000 }),
  },
  "permission-reject-only": {
    description: "Ask with no way to allow: the only choice is to reject",
    play: (options) => asking(options, { choices: ASK_OPTIONS.filter((choice) => choice.kind === "reject_once") }),
  },
  refusal: {
    description: "End the turn as a refusal",
    play: () => async (ctx) => {
      await say(ctx, "I can't help with that.");
      return { stopReason: "refusal" };
    },
  },
  "max-tokens": {
    description: "End the turn on the output limit, mid-sentence",
    play: () => async (ctx) => {
      await say(ctx, "Here is a long answer that runs out of room before it");
      return { stopReason: "max_tokens" };
    },
  },
  fill: {
    description: "Fill the context to N% of its window, to see the compact button",
    hint: "percent full (default 85)",
    // The command's number rides as `failures`, as every scenario's does.
    play: (options) => async (ctx) => {
      const percent = Math.min(100, Math.max(0, Number(options?.failures ?? 85)));
      const meter = echoMeters.get(ctx.sessionId) ?? { context: 0, cost: 0 };
      meter.context = Math.round((MOCK_CONTEXT_WINDOW * percent) / 100);
      echoMeters.set(ctx.sessionId, meter);
      await say(ctx, `The context is now ${percent}% full.`);
      ctx.emit({ sessionUpdate: "usage_update", used: meter.context, size: MOCK_CONTEXT_WINDOW });
      return { stopReason: "end_turn" };
    },
  },
  compact: {
    description: "Compact the conversation, as Claude does",
    play: () => async (ctx) => {
      // Each compaction its own id, as a harness mints them.
      const compactionId = `cmp_${Date.now().toString(36)}`;
      ctx.emit({ sessionUpdate: "compaction_update", compactionId, status: "in_progress" });
      await ctx.sleep(1_500);
      if (ctx.signal.aborted) return { stopReason: "cancelled" };
      ctx.emit({
        sessionUpdate: "compaction_update",
        compactionId,
        status: "completed",
        summary: [{ type: "text", text: "The conversation so far, summarized." }],
      });
      // Claude sends its terminal update again with its token counts: a
      // patch of the same compaction, not another one.
      ctx.emit({
        sessionUpdate: "compaction_update",
        compactionId,
        status: "completed",
        _meta: { contextCompaction: { version: 1, trigger: "manual", preTokens: 150_000, postTokens: 4_000 } },
      });
      // What compaction freed: the context starts over from the summary.
      const meter = echoMeters.get(ctx.sessionId);
      if (meter) meter.context = 4_000;
      ctx.emit({ sessionUpdate: "usage_update", used: 4_000, size: MOCK_CONTEXT_WINDOW });
      return { stopReason: "end_turn" };
    },
  },
  evict: {
    description: "Forget this session: its next load fails",
    play: () => async (ctx) => {
      evictedSessions.add(ctx.sessionId);
      await say(ctx, "This session is gone the next time it loads.");
    },
  },
  "fail-start": {
    description: "Fail the next new session's start",
    play: () => async (ctx) => {
      failNextNewSession = true;
      await say(ctx, "The next new session fails to start.");
    },
  },
};

/** The mock's commands, as a harness reports its own: what makes it
 *  misbehave, offered in the composer. Built on first use, like every
 *  value here: nothing runs at load, so a release build drops the file. */
export function mockCommands(): Json[] {
  return Object.entries(MISBEHAVIOURS).map(([name, { description, hint }]) => ({
    name,
    description,
    ...(hint ? { input: { hint } } : {}),
  }));
}

/** `/flaky 2` → the scenario the command names, with its options; null
 *  for a prompt that names none. Anywhere it stands as a word: a harness
 *  may get the command in a later block (Claude's goes last), and a
 *  widget's draft can't start with "/". A path (`src/error.ts`) isn't one. */
function misbehaviourFromPrompt(promptText: string): MockAgentConfig | null {
  const match = /(?:^|\s)\/([\w-]+)(?:[ \t]+(\d+))?(?=\s|$)/.exec(promptText);
  if (!match || !(match[1] in MISBEHAVIOURS)) return null;
  const count = match[2] === undefined ? undefined : Number(match[2]);
  return { scenario: match[1], options: count === undefined ? {} : { failures: count } };
}

// ─── Replay: a recording, played back ───────────────────────────────────────

export type ReplayOptions = {
  /** A recording from the debug panel's "Recording" button (debug-panel-recording.ts),
   *  or a fixture file in tests/agent/fixtures/). */
  recording: AgentRecording;
  /**
   * Which recorded turn this prompt plays. Default: the next unplayed turn
   * of the recording for this session, in order — so a test that sends the
   * recording's prompts in sequence gets the recording back in sequence.
   * Once every turn has played, further prompts replay the last one.
   */
  turn?: number;
  /**
   * Pacing. 0 (default) plays flat out, yielding a macrotask between events
   * so the UI streams; 1 reproduces the recorded gaps; n plays them n×
   * faster. Every gap is capped by `maxDelayMs`.
   */
  speed?: number;
  /** Cap on one inter-event gap when pacing (default 1500ms) — recordings
   *  of a thinking model have multi-second silences nobody wants to sit
   *  through in a test. */
  maxDelayMs?: number;
};

/** Per-session, per-recording cursor for the default "next turn" rule. */
const replayCursors = new Map<string, number>();

function replayCursorKey(sessionId: string, recording: AgentRecording) {
  return `${sessionId}\u0000${recording.taskId}\u0000${recording.recordedAt}`;
}

/**
 * Substitute the live workspace path for the recorded one wherever it
 * appears in an event (tool locations, fs/* paths, diff paths, resource
 * URIs) — a deep walk over strings, so the JSON shape is untouched.
 */
export function remapWorkspacePath<T>(value: T, from: string, to: string): T {
  if (!from || from === to) return value;
  const walk = (node: Json): Json => {
    if (typeof node === "string") {
      return node.includes(from) ? node.split(from).join(to) : node;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const out: Record<string, Json> = {};
      for (const [key, inner] of Object.entries(node)) out[key] = walk(inner);
      return out;
    }
    return node;
  };
  return walk(value) as T;
}

/**
 * Play one recorded turn through the real client: updates are emitted as
 * recorded; agent→client requests (permission, fs/*) are made for real and
 * the LIVE app answers them (the recorded reply is not imposed — the
 * permission card the test clicks is the real one); MCP calls run the real
 * tools through the mock loopback. The recorded stopReason/error ends the
 * turn; a cancel mid-replay stops it with "cancelled".
 */
export function replay(options: Json): MockScenario {
  const {
    recording,
    turn: turnIndex,
    speed = 0,
    maxDelayMs = 1500,
  } = (options ?? {}) as Partial<ReplayOptions>;
  if (!isAgentRecording(recording)) {
    throw new Error(
      "replay scenario needs options.recording in the notefig-agent-recording format",
    );
  }
  if (recording.turns.length === 0) {
    throw new Error("replay scenario: the recording has no turns");
  }

  return async (ctx) => {
    const turn =
      recording.turns[resolveReplayTurn(ctx.sessionId, recording, turnIndex)];
    const player = new ReplayPlayer(ctx, recording, { speed, maxDelayMs });
    for (const event of turn.events as RecordedEvent[]) {
      if (ctx.signal.aborted) return { stopReason: "cancelled" };
      await player.play(event);
    }
    if (ctx.signal.aborted) return { stopReason: "cancelled" };
    if (turn.error) throw new Error(turn.error.message);
    return { stopReason: turn.stopReason ?? "end_turn" };
  };
}

/** The default "next unplayed turn" rule, with an explicit index override. */
function resolveReplayTurn(
  sessionId: string,
  recording: AgentRecording,
  explicit: number | undefined,
): number {
  if (explicit !== undefined) {
    if (
      !Number.isInteger(explicit) ||
      explicit < 0 ||
      explicit >= recording.turns.length
    ) {
      throw new Error(
        `replay scenario: turn ${explicit} is out of range (recording has ${recording.turns.length} turns)`,
      );
    }
    return explicit;
  }
  const key = replayCursorKey(sessionId, recording);
  const index = Math.min(
    replayCursors.get(key) ?? 0,
    recording.turns.length - 1,
  );
  replayCursors.set(key, index + 1);
  return index;
}

/** Plays one recorded event against the live session, paced. */
class ReplayPlayer {
  private previousAt = 0;

  constructor(
    private readonly ctx: MockTurnContext,
    private readonly recording: AgentRecording,
    private readonly pace: { speed: number; maxDelayMs: number },
  ) {}

  private remap<T>(value: T): T {
    return remapWorkspacePath(
      value,
      this.recording.workspacePath,
      this.ctx.workspacePath,
    );
  }

  private withSession(params: Json): Json {
    return params && typeof params === "object" && !Array.isArray(params)
      ? { ...params, sessionId: this.ctx.sessionId }
      : params;
  }

  private gap(at: number): number {
    const { speed, maxDelayMs } = this.pace;
    const gap =
      speed > 0 ? Math.min((at - this.previousAt) / speed, maxDelayMs) : 0;
    this.previousAt = at;
    return Math.max(0, gap);
  }

  async play(event: RecordedEvent): Promise<void> {
    await this.ctx.sleep(this.gap(event.at));
    if (this.ctx.signal.aborted) return;
    switch (event.kind) {
      case "update":
        this.ctx.emit(this.remap(event.update));
        return;
      case "request":
        await this.ctx.request(
          event.method,
          this.withSession(this.remap(event.params)),
        );
        return;
      case "mcp":
        try {
          await this.ctx.mcp.call(event.method, this.remap(event.params));
        } catch (error) {
          // A recorded call that fails live (a tool the app no longer has,
          // a blob path that doesn't exist here) must not derail the
          // replay — the transcript entry for it already arrived as an
          // ACP update. Surface it, keep going.
          console.warn("[mock-harness] replayed MCP call failed:", error);
        }
    }
  }
}

// ─── The env-gated harness ──────────────────────────────────────────────────

export { MOCK_AGENT_MODE };

export type MockAgentConfig = {
  scenario: string;
  options?: Json;
  /** Extra fields every mock `session/new` / `session/load` answers with —
   *  `modes`, `models`, `configOptions` — so specs can seed the session's
   *  switchable settings (MET-81). Default: none advertised. */
  session?: Json;
  /** Commands and skills every mock session reports right after
   *  `session/new`, as Claude does. Default: none. */
  commands?: Json[];
  /** Mock agents spawned from now on advertise steering
   *  (`_session/steering`), as claude-agent-acp does. Default: off. */
  steering?: boolean;
};

let registry: Map<string, MockScenarioFactory> | null = null;

/** Every scenario by name, built on first use. */
function scenarioRegistry(): Map<string, MockScenarioFactory> {
  registry ??= new Map<string, MockScenarioFactory>([
    ["echo", () => echo()],
    ["longTranscript", (options) => longTranscript(options ?? {})],
    ["replay", (options) => replay(options)],
    ["steerable", (options) => steerable(options ?? {})],
    ...Object.entries(MISBEHAVIOURS).map(
      ([name, { play }]): [string, MockScenarioFactory] => [name, play],
    ),
  ]);
  return registry;
}

let activeConfig: MockAgentConfig = { scenario: "echo" };

/** Set the scenario future `session/prompt` turns play (all mock tasks). */
export function configureMockAgent(config: MockAgentConfig): void {
  if (!scenarioRegistry().has(config.scenario)) {
    throw new Error(
      `unknown mock scenario "${config.scenario}" (have: ${[...scenarioRegistry().keys()].join(", ")})`,
    );
  }
  activeConfig = config;
}

/** Extension point kept deliberately open — future agent-workflow tests
 *  register their own exchanges without touching this file. */
export function registerMockScenario(
  name: string,
  factory: MockScenarioFactory,
): void {
  scenarioRegistry().set(name, factory);
}

/** `@@mock:{"scenario":"longTranscript","options":{...}}` prompt directive —
 *  a one-turn config override, usable from the real composer. */
function configFromPrompt(promptText: string): MockAgentConfig | null {
  if (!promptText.startsWith("@@mock:")) return null;
  try {
    const parsed = JSON.parse(promptText.slice("@@mock:".length));
    if (
      typeof parsed?.scenario === "string" &&
      scenarioRegistry().has(parsed.scenario)
    ) {
      return parsed as MockAgentConfig;
    }
  } catch {
    // fall through — treat as a normal prompt
  }
  return null;
}

function promptText(params: Json): string {
  const blocks: Json[] = params?.prompt ?? [];
  return blocks
    .filter((block: Json) => block?.type === "text")
    .map((block: Json) => block.text)
    .join("\n");
}

let mockSessionCounter = 0;
/** This page's run, in its sessions' ids. */
let mockRun: string | null = null;
/** The scenario agent most recently attached — specs read the params its
 *  `session/set_*` calls captured. */
let lastScenarioAgent: FakeAgent | null = null;

/** The params the latest scenario agent captured for a `session/set_mode` /
 *  `set_model` / `set_config_option` call (null = never called). */
export function lastMockSetParams(method: string): Json {
  return lastScenarioAgent?.setParams.get(method) ?? null;
}
/** The most recent `session/prompt` params any mock agent received — the
 *  prompt as it went on the wire (text + resource_link parts), for specs
 *  that assert what the composer/widget actually sent. */
let lastMockPromptParams: Json = null;
/** Every prompt a mock agent was sent, in order, with the session it went
 *  to — what shows a retry went to the same session, with the same text. */
const mockPromptLog: { sessionId: string; text: string }[] = [];

/** `window.__mockAgent.prompts()`, for unit tests. */
export function mockPrompts(): { sessionId: string; text: string }[] {
  return [...mockPromptLog];
}

/**
 * Per-session update history for the scenario agent, keyed by sessionId and
 * module-level so it survives the transport (mock revival spawns a fresh
 * FakeAgent, exactly like respawning a real adapter). `session/load` replays
 * it the way real adapters replay their persisted store: each historical
 * user prompt as a single user_message_chunk, then the turn's updates —
 * which is what makes revival and the manual session refresh real in mock
 * mode instead of returning an empty transcript.
 */
let mockSessionHistories: Map<string, Json[]> | null = null;

/** Where the histories outlive the page, as a harness's store outlives its
 *  process: a reload, or a dev build's restart, still loads its sessions. */
const MOCK_HISTORIES_KEY = "notefig:mock-session-histories";

function histories(): Map<string, Json[]> {
  if (!mockSessionHistories) {
    try {
      const raw = globalThis.localStorage?.getItem(MOCK_HISTORIES_KEY);
      mockSessionHistories = new Map(raw ? JSON.parse(raw) : []);
    } catch {
      mockSessionHistories = new Map();
    }
  }
  return mockSessionHistories;
}

/** Written once a turn ends, not per update: a long transcript streams
 *  thousands of them. Best-effort — a full or blocked store keeps the
 *  histories in memory only. */
function saveMockHistories(): void {
  try {
    globalThis.localStorage?.setItem(
      MOCK_HISTORIES_KEY,
      JSON.stringify([...histories()]),
    );
  } catch {
    // in memory only
  }
}

function recordMockUpdate(sessionId: string, update: Json): void {
  let history = histories().get(sessionId);
  if (!history) {
    history = [];
    histories().set(sessionId, history);
  }
  history.push(update);
}

/**
 * The app side of a loopback pair whose far side is a scenario-driven
 * FakeAgent. One per task, same as a spawned process.
 */
export function createMockAgentTransport(
  spec: { taskId?: string; host?: MockAgentHost } = {},
): AgentTransport {
  const [appSide, agentSide] = createLoopbackPair();
  attachScenarioAgent(agentSide, spec.taskId ?? "", spec.host);
  return appSide;
}

function attachScenarioAgent(
  agentSide: LoopbackTransport,
  taskId: string,
  host: MockAgentHost | undefined,
): void {
  const needHost = () => {
    if (!host) throw new Error("this mock agent has no app host");
    return host;
  };
  const agent = new FakeAgent(agentSide);
  lastScenarioAgent = agent;
  let currentAbort: AbortController | null = null;
  // The live workspace path arrives as session/new's `cwd` (session/load
  // carries it too); scenarios need it to address files like a real
  // harness would.
  let workspacePath = "";

  agent.onNewSession = async (params) => {
    workspacePath = params?.cwd ?? "";
    if (failNextNewSession) {
      failNextNewSession = false;
      throw new Error("Couldn't start a session (mock)");
    }
    agent.commandsAfterNewSession = activeConfig.commands ?? mockCommands();
    return {
      // Unique across reloads: the histories outlive the counter.
      sessionId: `mock_session_${(mockRun ??= Math.random().toString(36).slice(2, 8))}_${++mockSessionCounter}`,
      ...(activeConfig.session ?? {}),
    };
  };

  agent.onLoadSession = async (params) => {
    workspacePath = params?.cwd ?? workspacePath;
    if (evictedSessions.delete(params.sessionId)) {
      throw new Error(`Session ${params.sessionId} not found (mock)`);
    }
    for (const update of histories().get(params.sessionId) ?? []) {
      agent.update(params.sessionId, update);
    }
    return { ...(activeConfig.session ?? {}) };
  };

  // The default set_config_option reflects into `newSessionResult`, which the
  // scenario agent doesn't use — answer from the configured session instead.
  agent.onSetConfigOption = async (params) => ({
    configOptions: (activeConfig.session?.configOptions ?? []).map(
      (option: Json) =>
        option.id === params.configId
          ? { ...option, currentValue: params.value }
          : option,
    ),
  });

  agent.onCancel = () => currentAbort?.abort();

  // Steering is advertised per spawn, as a real harness advertises it at
  // initialize. A steered message joins the history the way a harness
  // keeps it: as one more user message of the session.
  agent.steering = activeConfig.steering === true;
  const steerByDefault = agent.onSteer;
  agent.onSteer = async (params, self) => {
    const answer = await steerByDefault(params, self);
    if (answer?.outcome === "injected") {
      recordMockUpdate(params.sessionId, {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: promptText(params) },
      });
    }
    return answer;
  };

  agent.onPrompt = async (params) => {
    lastMockPromptParams = params;
    const text = promptText(params);
    mockPromptLog.push({ sessionId: params.sessionId, text });
    const config =
      configFromPrompt(text) ?? misbehaviourFromPrompt(text) ?? activeConfig;
    const factory = scenarioRegistry().get(config.scenario)!;
    const scenario: MockScenario = factory(config.options);

    // History mirrors what a real harness persists: the prompt replays as a
    // single user_message_chunk, then the turn's updates in order.
    recordMockUpdate(params.sessionId, {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text },
    });

    const abort = new AbortController();
    currentAbort = abort;
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        if (abort.signal.aborted) return resolve();
        const timer = setTimeout(resolve, ms);
        abort.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });

    try {
      const result = await scenario({
        sessionId: params.sessionId,
        taskId,
        workspacePath,
        promptText: text,
        prompt: params?.prompt ?? [],
        emit: (update) => {
          recordMockUpdate(params.sessionId, update);
          agent.update(params.sessionId, update);
        },
        sleep,
        signal: abort.signal,
        request: (method, params) => agent.request(method, params),
        mcp: { call: (method, params) => callMockMcp(taskId, method, params) },
        writeNatively: (path, content) =>
          writeNatively(needHost(), path, content),
        notifyWatcher: (path) => notifyWatcher(needHost(), workspacePath, path),
        moveNatively: (from, to) => moveNatively(needHost(), workspacePath, from, to),
        nextSteer: async (timeoutMs) => {
          if (abort.signal.aborted) return null;
          const steered = await Promise.race([
            agent.nextSteer(timeoutMs),
            new Promise<null>((resolve) =>
              abort.signal.addEventListener("abort", () => resolve(null), { once: true }),
            ),
          ]);
          return steered ? promptText(steered) : null;
        },
        exit: (reason) => void agentSide.close(new AgentTransportError("closed", reason)),
      });
      return (
        result ?? {
          stopReason: abort.signal.aborted ? "cancelled" : "end_turn",
        }
      );
    } finally {
      if (currentAbort === abort) currentAbort = null;
      saveMockHistories();
    }
  };
}

// ─── The MCP loopback ───────────────────────────────────────────────────────

type MockMcpLoopback = McpEndpoint & {
  /** Deliver one request line as a harness would; resolves with the
   *  handler's response line. */
  call(line: string): Promise<string>;
};

/** Live mock endpoints by taskId — the scenario agent reaches its task's
 *  tool server through here (there is no process or socket between them). */
const mockMcpEndpoints = new Map<string, MockMcpLoopback>();
let mockMcpRequestId = 0;

/**
 * The MCP seam's stand-in: an in-memory endpoint the scenario agent can
 * call directly. It never advertises an `mcpServer` (nothing spawns), but
 * the real request handler is attached to it by AgentTask.start exactly as
 * in production, so `tools/call` runs the real tools — which is what lets
 * recordings of widget_respond / workspace_* turns replay.
 */
export function createMockMcpEndpoint(
  spec: { taskId?: string } = {},
): McpEndpoint {
  let handler:
    ((line: string, respond: (line: string) => void) => void) | null = null;
  const endpoint: MockMcpLoopback = {
    async start() {},
    mcpServer: undefined,
    onRequest(callback) {
      handler = callback;
      return () => {
        if (handler === callback) handler = null;
      };
    },
    call(line) {
      return new Promise<string>((resolve, reject) => {
        if (!handler) {
          reject(new Error("mock MCP endpoint has no handler attached"));
          return;
        }
        handler(line, resolve);
      });
    },
    async close() {
      if (spec.taskId && mockMcpEndpoints.get(spec.taskId) === endpoint) {
        mockMcpEndpoints.delete(spec.taskId);
      }
    },
  };
  if (spec.taskId) mockMcpEndpoints.set(spec.taskId, endpoint);
  return endpoint;
}

/** One JSON-RPC MCP request against a task's mock endpoint; the `result`
 *  comes back, an `error` throws (same contract a harness sees). */
async function callMockMcp(
  taskId: string,
  method: string,
  params: Json,
): Promise<Json> {
  const endpoint = mockMcpEndpoints.get(taskId);
  if (!endpoint) {
    throw new Error(`no mock MCP endpoint for task "${taskId || "(none)"}"`);
  }
  const id = ++mockMcpRequestId;
  const reply = JSON.parse(
    await endpoint.call(JSON.stringify({ jsonrpc: "2.0", id, method, params })),
  );
  if (reply.error) {
    throw new Error(
      `MCP ${method} failed: ${reply.error.message ?? JSON.stringify(reply.error)}`,
    );
  }
  return reply.result;
}

declare global {
  interface Window {
    __mockAgent?: {
      configure: (config: MockAgentConfig) => void;
      register: (name: string, factory: MockScenarioFactory) => void;
      scenarios: () => string[];
      /** Collection row counts — DOM-independent, so specs can assert
       *  transcript size regardless of how the transcript renders. */
      stats: () => Promise<{
        tasks: number;
        turns: number;
        /** Turns that reached completed / error / cancelled. */
        settledTurns: number;
        entries: number;
      }>;
      /** The last `session/prompt` params a mock agent received. */
      lastPrompt: () => Json;
      /** Every prompt mock agents were sent, in order, and to which session. */
      prompts: () => { sessionId: string; text: string }[];
      /** The params the latest scenario agent captured for a
       *  `session/set_mode` / `set_model` / `set_config_option` call. */
      lastSet: (method: string) => Json;
      /** `configure({ scenario: "replay", options })` with validation —
       *  the recording is what the debug panel's Recording button copies. */
      replay: (
        recording: AgentRecording,
        options?: Omit<ReplayOptions, "recording">,
      ) => void;
    };
  }
}

/** Mock mode only: `window.__mockAgent`, over the app's agent store. */
export const mockAgentModule = defineModule({
  name: "mock-agent",
  needs: [agentStoreModule],
  boot: (_api, ctx) => {
    if (!MOCK_AGENT_MODE || typeof window === "undefined") return;
    const store = ctx.use("agentStore");
    window.__mockAgent = {
      configure: configureMockAgent,
      register: registerMockScenario,
      scenarios: () => [...scenarioRegistry().keys()],
      stats: async () => {
        const turns = store.turns.toArray;
        return {
          tasks: store.tasks.toArray.length,
          turns: turns.length,
          settledTurns: turns.filter((turn) =>
            ["completed", "error", "cancelled"].includes(turn.status),
          ).length,
          entries: store.entries.toArray.length,
        };
      },
      lastPrompt: () => lastMockPromptParams,
      prompts: mockPrompts,
      lastSet: lastMockSetParams,
      replay: (recording, options) =>
        configureMockAgent({
          scenario: "replay",
          options: { ...options, recording },
        }),
    };
    // eslint-disable-next-line no-console
    console.info(
      "[mock-harness] VITE_AGENT_MOCK on — agent transports are mocked",
    );
    return () => {
      delete window.__mockAgent;
    };
  },
});
