/**
 * A harness adapter is the code half of a harness: it hooks into the task
 * lifecycle to do whatever that harness demands before it spawns — write a
 * config file, inject env, put the MCP server on the ACP wire. Built-in
 * harnesses each have their own (one file per harness in this folder); a
 * runtime custom harness (settings data only) has no adapter code of its
 * own and resolves to the one its `mcpRegistration` mode names. Either way
 * `core.harnessAdapters.adapterFor` is the one lookup, so the agent service
 * invokes a hook and reads none of its meaning.
 *
 * Hooks get their effects (filesystem, warnings) handed in through the
 * context rather than importing a platform, which keeps the adapters
 * unit-testable with plain fakes.
 */
import {
  MCP_SERVER_NAME,
  type AvailableCommand,
  type ContentBlock,
  type Cost,
  type McpServer,
  type PromptCommand,
  type PromptResponse,
  type SessionConfigSelect,
  type SessionNotification,
  type TokenCounts,
  type UsageLimits,
} from "@notefig/shared/agent";

/** The stdio variant of ACP's `McpServer` union — the only one that maps
 *  onto a harness config file's local-command shape. HTTP/SSE servers can
 *  only ride the ACP wire. */
export type StdioMcpServer = Extract<McpServer, { command: string }>;

export function isStdioMcpServer(
  server: McpServer | undefined,
): server is StdioMcpServer {
  return server !== undefined && "command" in server;
}

/** What the invoke hook settles for the spawn. */
export interface HarnessSpawnPrep {
  /** Merged over the harness's own env for this spawn. */
  env: Record<string, string>;
  /** Whether the MCP server rides ACP `session/new.mcpServers`. */
  passThroughSessionNew: boolean;
  /** Harness-specific extension fields spread into the ACP `session/new`
   *  and `session/load` requests verbatim. The service applies them
   *  without reading them (devin's `additionalDirectories`). */
  sessionParams: Record<string, unknown>;
}

/** What an invoke hook may know and do. Deliberately thin: the workspace,
 *  path joining in the host's flavor (win32 vs posix), the app dir the host
 *  owns, and the two effects a dialect has needed so far. */
export interface HarnessInvokeContext {
  workspacePath: string;
  joinPath: (...parts: string[]) => string;
  /** The app-owned directory name inside the workspace, supplied by the
   *  host from its own source of truth (desktop's `APP_DIR_NAME`) so this
   *  module holds no second copy of it. */
  appDir: string;
  /** The harness's static env, for dialects that must layer onto a value
   *  the user set themselves (OpenCode's `OPENCODE_CONFIG_CONTENT`). */
  harnessEnv: Record<string, string>;
  /** This task's app-tools endpoint; undefined when the app offers none. */
  mcpServer: McpServer | undefined;
  /** A task session: every file write the harness makes must reach the
   *  app first (ACP `fs/write_text_file`, or a permission request the
   *  adapter's `pendingWrite` reads), where sync's claims answer it. False
   *  for a probe, which writes nothing. */
  gateWrites: boolean;
  /** Write files, creating parents; failures come back, never throw. */
  writeFiles: (
    files: { path: string; content: string }[],
  ) => Promise<{ failed: { message: string }[] }>;
  /** Task-scoped console warning. */
  warn: (label: string, detail?: string) => void;
}

/** What a harness reports about usage beyond tokens. */
export type UsageReporting = {
  /** Sends a running cost (`usage_update.cost`). */
  cost: boolean;
  /** Sends account limits the app reads. */
  limits: boolean;
};

/** Anything a harness may tag with vendor `_meta`. */
export type WithMeta = { _meta?: Record<string, unknown> | null };

export type UsageUpdate = Extract<
  SessionNotification["update"],
  { sessionUpdate: "usage_update" }
>;

/** One model's share of a turn, as a harness splits it. */
export type ModelTokens = { model: string; tokens: TokenCounts };

/**
 * How a harness counts a turn (docs/architecture/spikes/
 * acp-token-usage-spike.md). The agent subsystem's normalizer
 * (`turn-usage.ts`) folds these into the shared usage shapes; every vendor
 * `_meta` field it needs is read here, by the harness that sends it.
 */
export interface UsageReader {
  /** Whether `PromptResponse.usage.inputTokens` already includes cache
   *  reads (they are taken out, so input is uncached only). */
  cacheInInput(response: PromptResponse): boolean;
  /** The session-running cost a `usage_update` reports, if any. */
  costTotal(update: UsageUpdate): Cost | null;
  /** The turn's tokens summed from per-request updates, for a harness whose
   *  `PromptResponse.usage` covers its last request only; null = the
   *  response stands. */
  requestTokens(updates: readonly UsageUpdate[]): TokenCounts | null;
  /** The harness's own per-model split of a turn, if it sends one. */
  modelRows(response: PromptResponse): ModelTokens[] | null;
  /** The model a `usage_update` names, if it names one. */
  updateModel(update: UsageUpdate): string | null;
}

/** ACP's own `usage_update.cost`, as money. */
export function acpCostTotal(update: UsageUpdate): Cost | null {
  const cost = update.cost;
  return cost && typeof cost.amount === "number"
    ? { amount: cost.amount, currency: cost.currency, type: "currency" }
    : null;
}

/** A harness that reports through ACP's own fields alone. */
export const ACP_USAGE: UsageReader = {
  cacheInInput: () => false,
  costTotal: acpCostTotal,
  requestTokens: () => null,
  modelRows: () => null,
  updateModel: () => null,
};

/** A non-negative finite count, or 0. */
export function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

/** ACP's raw token counts as normalized ones; with `cacheInInput`, cache
 *  reads are taken out of input. */
export function tokensFrom(
  raw: NonNullable<PromptResponse["usage"]>,
  cacheInInput: boolean,
): TokenCounts {
  const cacheRead = count(raw.cachedReadTokens);
  const input = count(raw.inputTokens);
  return {
    input: cacheInInput ? Math.max(0, input - cacheRead) : input,
    cacheRead,
    cacheWrite: count(raw.cachedWriteTokens),
    output: count(raw.outputTokens),
    thought: count(raw.thoughtTokens),
  };
}

/** A harness's brand mark as SVG data, drawn in `currentColor` so it
 *  follows the surrounding text in both themes. Data rather than a
 *  component, so nothing reading an adapter pulls React. */
export type HarnessMark = {
  viewBox: string;
  fillRule?: "evenodd";
  paths: readonly { d: string; opacity?: number }[];
};

/** What a harness offers: what a probe found, or a session reported, and
 *  what its row keeps (`HarnessRow.catalog`). */
export interface HarnessCatalog {
  /** Its switchable settings, the model among them; null = not known. */
  configOptions: SessionConfigSelect[] | null;
  /** Its commands and skills; null = not known. */
  commands: AvailableCommand[] | null;
}

/** What a catalog probe may do — handed in, so an adapter imports no
 *  platform. Each is null when it couldn't run. */
export interface CatalogProbeIo {
  /** Run the harness's own command (not its ACP args) with these args in
   *  the user's login shell. */
  runHarness(args: string[]): Promise<{ stdout: string; exitCode: number } | null>;
  /** Spawn the harness, open a session in a directory that is no
   *  workspace, keep what it reports for a moment, then close it. Nothing
   *  is prompted. */
  probeSession(): Promise<HarnessCatalog | null>;
}

/**
 * Where a context compaction stands, as a harness reports it: ACP's own
 * `compaction_update` (Claude, OpenCode), or a vendor notification its
 * adapter reads (`HarnessAdapter.compaction`).
 */
export type CompactionSignal = {
  /** The harness's id for the compaction, when it gives one: a later
   *  signal with the same id patches it (ACP's `compactionId`). */
  id?: string;
} & (
  | { status: "in_progress" }
  /** `summary`: what the agent keeps of the conversation, as shown to the
   *  user, when the harness says. */
  | { status: "completed"; summary?: string }
  | { status: "cancelled" }
  | { status: "failed"; error?: string }
);

/** How a harness compacts its context. */
export interface HarnessCompaction {
  /** The command (of those it offers) that compacts on request. */
  command: string;
  /** The compaction a notification of its own reports, for a harness that
   *  reports compaction outside ACP's `compaction_update`. */
  fromNotification?(method: string, params: Record<string, unknown>): CompactionSignal | null;
  /** Its compact command's turn ends before the compaction does, and a
   *  prompt sent meanwhile cancels it: the prompts behind it wait until it
   *  reports an end. */
  outlivesTurn?: boolean;
}

export interface HarnessAdapter {
  /** Runs once per task, after the app-tools MCP endpoint is live and
   *  before the harness process spawns. */
  onInvoke(context: HarnessInvokeContext): Promise<HarnessSpawnPrep>;
  /** What it reports beyond tokens, as the token-usage spike found it
   *  (docs/architecture/spikes/acp-token-usage-spike.md). A view uses this
   *  to grey out what a harness will never fill, rather than show an empty
   *  chart as if nothing had been spent. */
  reporting: UsageReporting;
  /** Vendor capabilities it reads from `initialize`'s
   *  `clientCapabilities._meta`. */
  clientMeta?: Record<string, unknown>;
  /** How it counts a turn. */
  usage: UsageReader;
  /** The agent an update or chunk came from, for a harness that streams
   *  its subagents into the parent session: `"root"` for the session's own
   *  agent, a subagent's id, or null when it isn't tagged. */
  agentOf?(update: WithMeta): string | null;
  /** Prefixes it mints the app's MCP tool names under
   *  (`mcp__notefig__widget_respond`), stripped so the transcript and
   *  the widget see the plain tool name. */
  toolNamePrefixes: readonly string[];
  /** The tool a call names, for a harness whose title is prose instead
   *  (Devin: "Calling widget_respond from notefig"); null when it doesn't
   *  say. Its prefixes are stripped like a title's. */
  toolNameOf?(update: WithMeta): string | null;
  /** Whether a failed prompt's error means it needs a sign-in, for a
   *  harness that says so differently from claude-agent-acp
   *  (`needsSignIn`). */
  isAuthError?(message: string): boolean;
  /** Its brand mark; none draws a generic bot. */
  logo?: HarnessMark;
  /** The account limits a `usage_update`'s `_meta` carries, for a harness
   *  that reports them there. */
  limits?(meta: Record<string, unknown>): UsageLimits | null;
  /** Find what it offers before any session the user starts, for the
   *  harness catalog. None (a custom harness): only its sessions tell. */
  discoverCatalog?(io: CatalogProbeIo): Promise<HarnessCatalog | null>;
  /** Put a command's `/name` where this harness runs it from. None: at the
   *  start of the prompt's first text block, where most harnesses look. */
  placeCommand?(blocks: ContentBlock[], name: string): ContentBlock[];
  /** How it compacts its context; none (a custom harness) offers no
   *  compaction of its own. */
  compaction?: HarnessCompaction;
  /** The file write a permission request's `rawInput` asks to make, for a
   *  harness that writes to disk itself: its path, and the text it would
   *  leave given the file's. Null when the request isn't a file write. */
  pendingWrite?(rawInput: unknown): { path: string; text: (current: string) => string } | null;
}

/**
 * A prompt's blocks with its commands placed (`@skill:` directives). The
 * first runs as the harness's own command, where its adapter puts it; any
 * further one can't, so the prompt asks for it in words instead.
 */
export function placeCommands(
  adapter: Pick<HarnessAdapter, "placeCommand">,
  blocks: ContentBlock[],
  commands: PromptCommand[] = [],
): ContentBlock[] {
  const [first, ...rest] = commands;
  if (!first) return blocks;
  const asked = rest.length
    ? withFirstText(blocks, (text) =>
        `${text}\n\n${rest.map(({ name }) => `Also use the \`${name}\` skill.`).join(" ")}`,
      )
    : blocks;
  return adapter.placeCommand
    ? adapter.placeCommand(asked, first.name)
    : withFirstText(asked, (text) => (text ? `/${first.name} ${text}` : `/${first.name}`));
}

/** The blocks with the first text block's text rewritten. */
function withFirstText(
  blocks: ContentBlock[],
  rewrite: (text: string) => string,
): ContentBlock[] {
  const index = blocks.findIndex((block) => block.type === "text");
  if (index === -1) return [{ type: "text", text: rewrite("").trim() }, ...blocks];
  return blocks.map((block, at) =>
    at === index && block.type === "text" ? { ...block, text: rewrite(block.text) } : block,
  );
}

/** For a harness whose throwaway session leaves nothing behind: open one
 *  and keep what it reports. */
export const discoverBySession: HarnessAdapter["discoverCatalog"] = (io) =>
  io.probeSession();

/** claude-agent-acp's `mcp__<server>__<tool>` (v2-mcp-passthrough-spike.md). */
export const CLAUDE_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;
/** OpenCode's `<server>_<tool>` (v2-opencode-config-mcp-spike.md). */
export const OPENCODE_TOOL_PREFIX = `${MCP_SERVER_NAME}_`;
/** For a harness whose prefix was never recorded: strip either. */
export const KNOWN_TOOL_PREFIXES = [CLAUDE_TOOL_PREFIX, OPENCODE_TOOL_PREFIX];

/** The plain name a tool call goes by in the transcript (`widget_respond`):
 *  the tool its harness names, else its title, either one's MCP prefix
 *  stripped. Undefined when it has neither, so an update keeps its call's. */
export function toolCallTitle(
  adapter: Pick<HarnessAdapter, "toolNamePrefixes" | "toolNameOf">,
  update: WithMeta & { title?: string | null },
): string | undefined {
  const name = adapter.toolNameOf?.(update) || update.title;
  if (!name) return undefined;
  const prefix = adapter.toolNamePrefixes.find((p) => name.startsWith(p));
  return prefix ? name.slice(prefix.length) : name;
}

/** Whether a tool call is one of the app's own MCP tools: named under a
 *  prefix its harness mints, or so by its harness's reader. */
export function callsAppTool(
  adapter: Pick<HarnessAdapter, "toolNamePrefixes" | "toolNameOf">,
  update: WithMeta & { title?: string | null },
): boolean {
  const name = adapter.toolNameOf?.(update) || update.title;
  return !!name && adapter.toolNamePrefixes.some((prefix) => name.startsWith(prefix));
}

/** Whether a failed prompt's error means the harness needs a sign-in: its
 *  own test, else claude-agent-acp's "Authentication required"
 *  (docs/architecture/spikes/phase1-auth-spike.md). */
export function needsSignIn(
  adapter: Pick<HarnessAdapter, "isAuthError">,
  message: string,
): boolean {
  return adapter.isAuthError?.(message) ?? /authentication required/i.test(message);
}

/** Reports nothing beyond tokens. */
export const NO_REPORTING: UsageReporting = { cost: false, limits: false };

export const NO_PREP: HarnessSpawnPrep = {
  env: {},
  passThroughSessionNew: false,
  sessionParams: {},
};
