import type {
  PromptResponse,
  TokenCounts,
  UsageLimitStatus,
  UsageLimitWindow,
  UsageLimits,
} from "@notefig/shared/agent";
import {
  ACP_USAGE,
  CLAUDE_TOOL_PREFIX,
  NO_PREP,
  count,
  type HarnessAdapter,
  type ModelTokens,
  type UsageUpdate,
  discoverBySession,
} from "./adapter";

type Meta = Record<string, unknown>;

const HOUR_MS = 3_600_000;

function isRecord(value: unknown): value is Meta {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// ─── Claude (`_claude/rateLimit`, on usage_update) ──────────────────────────
//
// { status: "allowed" | "allowed_warning" | "rejected", resetsAt (s),
//   rateLimitType, utilization, isUsingOverage, overageStatus,
//   unifiedWindows?: { five_hour: { utilization, resetsAt (s) }, seven_day, … } }
//
// Sent on the SDK's `rate_limit_event`, i.e. only when something changed.
// `unifiedWindows` is optional; without it the event speaks for the one
// window `rateLimitType` names, so a report can carry a single window and
// the store merges windows across reports.

const CLAUDE_WINDOW_DURATIONS: Record<string, number> = {
  five_hour: 5 * HOUR_MS,
  seven_day: 7 * 24 * HOUR_MS,
  seven_day_opus: 7 * 24 * HOUR_MS,
  seven_day_sonnet: 7 * 24 * HOUR_MS,
  seven_day_overage_included: 7 * 24 * HOUR_MS,
};

function claudeStatus(status: unknown): UsageLimitStatus {
  if (status === "allowed") return "ok";
  if (status === "allowed_warning") return "warning";
  if (status === "rejected") return "blocked";
  return "unknown";
}

/** One window from `{ utilization, resetsAt (s) }`, or null without a
 *  utilization to show. */
function claudeWindow(id: string, fields: Meta): UsageLimitWindow | null {
  const utilization = finite(fields.utilization);
  if (utilization === null) return null;
  const resetsAt = finite(fields.resetsAt);
  return {
    id,
    utilization,
    resetsAt: resetsAt === null ? null : resetsAt * 1000,
    durationMs: CLAUDE_WINDOW_DURATIONS[id] ?? null,
  };
}

function claudeWindows(rateLimit: Meta): UsageLimitWindow[] {
  const unified = isRecord(rateLimit.unifiedWindows) ? rateLimit.unifiedWindows : {};
  const windows = Object.entries(unified).flatMap(([id, fields]) => {
    const window = isRecord(fields) ? claudeWindow(id, fields) : null;
    return window ? [window] : [];
  });
  // The window the event itself is about, when unifiedWindows left it out.
  const type = rateLimit.rateLimitType;
  if (typeof type === "string" && !windows.some((window) => window.id === type)) {
    const window = claudeWindow(type, rateLimit);
    if (window) windows.push(window);
  }
  return windows;
}

/** Claude's account limits, from a `usage_update`'s `_meta`. */
export function claudeLimits(meta: Meta): UsageLimits | null {
  const rateLimit = meta["_claude/rateLimit"];
  if (!isRecord(rateLimit)) return null;
  return {
    status: claudeStatus(rateLimit.status),
    windows: claudeWindows(rateLimit),
    usingOverage:
      typeof rateLimit.isUsingOverage === "boolean" ? rateLimit.isUsingOverage : null,
  };
}

// ─── Usage ──────────────────────────────────────────────────────────────────
//
// Claude splits a turn's tokens per model in `_meta.quota.model_usage` — the
// fuller figure, counting subagents, side calls (titles) and compaction — and
// reports cost only in total, as ACP's running `usage_update.cost`. The update
// names the main model in `_claude/model`.
//
// A steered turn (MET-311) runs as two cycles under one prompt; its response
// counts both, except when the turn is then cancelled: that response counts
// only the last cycle. The running cost still counts everything.

type QuotaTokenCount = {
  inputTokens?: number;
  cachedInputTokens?: number;
  cachedWriteTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
};

function quotaTokens(tokenCount: QuotaTokenCount): TokenCounts {
  return {
    input: count(tokenCount.inputTokens),
    cacheRead: count(tokenCount.cachedInputTokens),
    cacheWrite: count(tokenCount.cachedWriteTokens),
    output: count(tokenCount.outputTokens),
    thought: count(tokenCount.reasoningOutputTokens),
  };
}

/** Claude's per-model rows (`_meta.quota.model_usage`), when present. */
export function claudeModelRows(response: PromptResponse): ModelTokens[] | null {
  const quota = (response._meta as { quota?: unknown } | null | undefined)
    ?.quota as { model_usage?: unknown } | undefined;
  if (!Array.isArray(quota?.model_usage)) return null;
  const rows: ModelTokens[] = [];
  for (const row of quota.model_usage as unknown[]) {
    const { model, token_count } = (row ?? {}) as {
      model?: unknown;
      token_count?: QuotaTokenCount;
    };
    if (typeof model !== "string" || !token_count) continue;
    rows.push({ model, tokens: quotaTokens(token_count) });
  }
  return rows.length > 0 ? rows : null;
}

/** The model a `usage_update` names (`_claude/model`). */
export function claudeUpdateModel(update: UsageUpdate): string | null {
  const model = (update._meta as Record<string, unknown> | null | undefined)?.[
    "_claude/model"
  ];
  return typeof model === "string" ? model : null;
}

const GATED_WRITES = {
  _meta: { claudeCode: { options: { settings: { permissions: { ask: ["Edit", "Write"] } } } } },
};

/** The text an Edit or Write tool call would leave: Write's content, or
 *  Edit's replacement (every occurrence with `replace_all`, as the tool
 *  does). An edit whose old string isn't there changes nothing here; the
 *  tool fails it. */
export function claudePendingWrite(rawInput: unknown): { path: string; text: (current: string) => string } | null {
  const input = (rawInput ?? {}) as Record<string, unknown>;
  const { file_path: path, content, old_string: from, new_string: to, replace_all: all } = input;
  if (typeof path !== "string") return null;
  if (typeof content === "string") return { path, text: () => content };
  if (typeof from !== "string" || typeof to !== "string") return null;
  return {
    path,
    text: (current) => (all === true ? current.split(from).join(to) : current.replace(from, () => to)),
  };
}

/**
 * Claude Code, through the bundled claude-agent-acp sidecar.
 *
 * "session-new": the adapter takes the server over the wire, in
 * `session/new.mcpServers` (claude-agent-acp — verified in
 * v2-mcp-passthrough-spike.md). Nothing to write, nothing to inject; the
 * only mode that can carry a non-stdio server.
 */
export const claudeCodeAdapter: HarnessAdapter = {
  // A session that is never prompted writes no session file (spike: ~1–2s).
  discoverCatalog: discoverBySession,
  // claude-agent-acp runs a command only from the prompt's LAST block, as
  // text starting with "/" — anywhere else it is prose (MET-222 spike, on
  // 0.81.2). The blocks before it still reach the model.
  placeCommand: (blocks, name) => [...blocks, { type: "text", text: `/${name}` }],
  onInvoke: async ({ mcpServer, gateWrites }) => ({
    ...NO_PREP,
    passThroughSessionNew: mcpServer !== undefined,
    // Claude's Edit and Write go straight to disk. An ask rule holds in
    // every mode, auto-accept and bypass included, so each one reaches
    // `session/request_permission` first, where sync answers it (at once,
    // granted, while nobody else is editing).
    sessionParams: gateWrites ? GATED_WRITES : {},
  }),
  pendingWrite: claudePendingWrite,
  // claude-agent-acp turns a sign-out into "Authentication required" only
  // when Claude Code's text says "Please run /login"; an expired login
  // ("Login expired · Run /login to sign in again") reaches here as an
  // internal error with that text (0.81.2).
  isAuthError: (message) => /authentication required|run \/login\b/i.test(message),
  // `/compact` runs within its turn, reported as ACP `compaction_update`s
  // to a client that takes them.
  compaction: { command: "compact" },
  // Cost on `usage_update`; rate-limit windows in its `_meta`.
  reporting: { cost: true, limits: true },
  toolNamePrefixes: [CLAUDE_TOOL_PREFIX],
  usage: { ...ACP_USAGE, modelRows: claudeModelRows, updateModel: claudeUpdateModel },
  limits: claudeLimits,
  logo: {
    viewBox: "0 0 24 24",
    fillRule: "evenodd",
    paths: [
      { d: "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" },
    ],
  },
};
