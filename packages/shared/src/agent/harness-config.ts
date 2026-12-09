import { z } from "zod";

/** Substituted with the workspace path when a harness spawns (`args`, `cwd`). */
export const WORKSPACE_PLACEHOLDER = "${workspace}";

/**
 * Adapters shipped with the hosts (MET-210), by sidecar name. Each has a
 * folder `sidecars/<name>/` at the repo root whose package.json pins the
 * adapter version; `sidecars/bundle.mjs` installs and bundles it, the
 * desktop build compiles that into an executable next to the app binary and
 * the CLI build vendors it into its dist.
 */
export const SIDECAR_NAMES: readonly string[] = ["claude-agent-acp"];

/**
 * `HarnessDefinition.command` scheme naming a bundled sidecar instead of a
 * PATH executable: `sidecar:claude-agent-acp`. Resolution is the HOST's job
 * (the Tauri app maps it to the file beside its own executable; the CLI
 * worker to its vendored bundle) — shared code only names it.
 */
export const SIDECAR_SCHEME = "sidecar:";

/** The sidecar a `command` names, or null for an ordinary executable. */
export function parseSidecarCommand(command: string): string | null {
  if (!command.startsWith(SIDECAR_SCHEME)) return null;
  const name = command.slice(SIDECAR_SCHEME.length);
  return SIDECAR_NAMES.includes(name) ? name : null;
}

export function sidecarCommand(name: string): string {
  return `${SIDECAR_SCHEME}${name}`;
}

/**
 * A harness definition describes how to spawn an ACP agent adapter on the
 * user's machine. Definitions come from Metrists built-ins or user settings —
 * never from document content (spawning is gated by per-workspace trust).
 */
export const HarnessDefinitionSchema = z.object({
  /** Stable identifier, e.g. "claude-code" */
  id: z.string().min(1),
  /** Human-readable name shown in settings and the agent panel */
  label: z.string().min(1),
  /** Executable to spawn (resolved against PATH), or `sidecar:<name>` for
   *  an adapter bundled with the app (see {@link SIDECARS}). */
  command: z.string().min(1),
  /** `${workspace}` in an arg is replaced with the workspace path at spawn. */
  args: z.array(z.string()).default([]),
  env: z.record(z.string()).default({}),
  /**
   * Discovery probe: a shell snippet whose stdout is the evidence the
   * harness is installed (typically a resolved binary path); empty output ⇒
   * not found. Absent = `command -v <command>`. Needed when `command` alone
   * says nothing about availability — e.g. claude-code's bundled adapter is
   * always present; what matters is whether the Claude CLI it drives is.
   */
  probeCommand: z.string().optional(),
  /**
   * Shown when the adapter reports authentication is required, e.g.
   * "Run `claude login` in a terminal on this machine."
   */
  authHint: z.string().optional(),
  /**
   * A shell command that signs in without a terminal: it opens the
   * browser, waits for the sign-in to finish, and exits 0 (MET-304). The
   * sign-in card runs it from a button; absent, the card shows `authHint`.
   */
  loginCommand: z.string().optional(),
  /**
   * Terminal command template that reopens an existing session in the
   * harness's own CLI — `${sessionId}` and `${workspace}` are substituted
   * as ALREADY shell-quoted arguments (see `buildHarnessResumeCommand`), so
   * templates must NOT wrap the placeholders in their own quotes. Optional:
   * absent means the harness has no known way to resume by id, and resume
   * affordances are hidden.
   */
  resumeCommand: z.string().optional(),
  /**
   * How this harness learns about the app's MCP tool server — set from the
   * capability matrix (docs/architecture/acp-capability-matrix.md), NOT from
   * the adapter's self-reported `mcpCapabilities` (unreliable: OpenCode
   * advertises http/sse but ignores `session/new.mcpServers`).
   * - "session-new": pass the server through ACP `session/new.mcpServers`
   *   (claude-agent-acp — verified in v2-mcp-passthrough-spike.md).
   * - "opencode-config": write a per-task config file registering the server
   *   and point the spawned process at it via `OPENCODE_CONFIG` (verified in
   *   v2-opencode-config-mcp-spike.md).
   * - "devin-config": write the server into a devin project config under the
   *   app dir and name that dir in the session's `additionalDirectories`,
   *   since devin reads MCP servers only from config files in the session's
   *   scopes and honors no env knob for them (devin-acp-mcp-spike.md).
   * - "none": harness gets no app tools.
   */
  mcpRegistration: z.enum([
    "session-new",
    "opencode-config",
    "devin-config",
    "none",
  ]),
});

/** How a harness is handed the app's MCP server. Each mode names a harness
 *  adapter that realizes it (desktop `modules/harness-adapters/`). */
export type McpRegistrationMode = HarnessDefinition["mcpRegistration"];

export type HarnessDefinition = z.infer<typeof HarnessDefinitionSchema>;

/** Safe as a bare (unquoted) POSIX shell word — no quoting needed. */
const SHELL_SAFE_WORD = /^[A-Za-z0-9_.,:/@%^+=-]+$/;

/**
 * Render a value as one literal POSIX shell argument. Single quotes make
 * everything literal ($, backticks, spaces); embedded single quotes close,
 * escape, and reopen ('\''). Values that are plainly safe stay bare so the
 * common command reads clean.
 */
function shellQuoteArg(value: string): string {
  if (SHELL_SAFE_WORD.test(value)) return value;
  return `'${value.split("'").join("'\\''")}'`;
}

/** A placeholder the template author wrapped in their own quotes — e.g.
 *  `"${workspace}"` (the pre-quoting built-in's shape, or a hand-written
 *  custom template). Nesting our single-quoted value inside those quotes
 *  would re-enable `$(...)` inside double quotes and inject literal quote
 *  characters inside single ones, so the wrapper is stripped and our own
 *  quoting becomes the only quoting. */
const QUOTED_PLACEHOLDER = /(["'])(\$\{(?:sessionId|workspace)\})\1/g;

/** Which shell the rendered resume command targets. Templates are authored
 *  in POSIX; "powershell" re-renders the same template for the Windows
 *  default terminal (MET-157). */
export type ResumeShellDialect = "posix" | "powershell";

/** PowerShell literal argument: single quotes, embedded quotes doubled.
 *  Set-Location handles cross-drive `cd` natively (no cmd.exe `/d`). */
function powershellQuoteArg(value: string): string {
  if (SHELL_SAFE_WORD.test(value)) return value;
  return `'${value.split("'").join("''")}'`;
}

/**
 * Fill a harness's `resumeCommand` template for one concrete session.
 * Substituted values are shell-quoted — a workspace path containing spaces,
 * quotes, or `$(...)` pastes into a terminal as the literal argument, never
 * as syntax. Returns null when the harness declares no template — callers
 * hide the affordance rather than guessing a CLI invocation.
 *
 * "powershell" additionally rewrites ` && ` to `; ` — Windows PowerShell
 * 5.1 (the OS default) has no pipeline-chain operators, and `;` preserves
 * the sequencing the templates rely on.
 */
export function buildHarnessResumeCommand(
  harness: HarnessDefinition,
  params: { sessionId: string; workspacePath: string },
  dialect: ResumeShellDialect = "posix",
): string | null {
  if (!harness.resumeCommand) return null;
  const quote = dialect === "powershell" ? powershellQuoteArg : shellQuoteArg;
  let template = harness.resumeCommand.replace(QUOTED_PLACEHOLDER, "$2");
  if (dialect === "powershell") {
    template = template.split(" && ").join("; ");
  }
  // split/join = replaceAll (this package's TS lib predates ES2021).
  return template
    .split("${sessionId}")
    .join(quote(params.sessionId))
    .split("${workspace}")
    .join(quote(params.workspacePath));
}

/** The argv and working directory a harness process spawns with. Lives with
 *  the harness apparatus (spawn shape is harness behavior, not definition
 *  data) so every platform host — the desktop Tauri adapter and the web
 *  tier's agent worker — resolves it one way instead of each re-deriving
 *  the `${workspace}` templating. Every harness spawns in the workspace
 *  itself; anything a dialect needs scoped elsewhere rides its `onInvoke`
 *  plan (env, files, sessionParams), never the process cwd. */
export function resolveHarnessSpawn(
  harness: HarnessDefinition,
  workspacePath: string,
): { args: string[]; cwd: string } {
  return {
    args: harness.args.map((arg) =>
      // split/join = replaceAll (this package's TS lib predates ES2021).
      arg.split(WORKSPACE_PLACEHOLDER).join(workspacePath),
    ),
    cwd: workspacePath,
  };
}

/**
 * Harnesses Notefig knows how to spawn out of the box. A future
 * Notefig-owned harness is another entry here; what each one does
 * differently at run time is its adapter's (desktop
 * `modules/harness-adapters/`).
 */
export const BUILT_IN_HARNESSES: HarnessDefinition[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    // The adapter ships inside the app (MET-210); it drives the user's own
    // Claude Code CLI, found on PATH or via CLAUDE_CODE_EXECUTABLE.
    command: sidecarCommand("claude-agent-acp"),
    args: [],
    env: {},
    // The bundled adapter is always present; the meaningful availability
    // signal is the Claude Code CLI itself (which the adapter's auth flow
    // needs anyway — see authHint).
    probeCommand: "command -v claude",
    authHint: "Run `claude /login` in a terminal on this machine.",
    // `auth login`, not the TUI's `/login`: it needs no terminal, and
    // returns once the browser's sign-in lands on its localhost callback.
    loginCommand: "claude auth login",
    // Claude sessions are keyed by cwd, so the resume must run from the
    // workspace (verified in acp-two-way-spike.md — external `--resume`
    // appends to the same session file). No quotes around the placeholders:
    // substitution shell-quotes the values itself.
    resumeCommand: "cd ${workspace} && claude --resume ${sessionId}",
    mcpRegistration: "session-new",
  },
  {
    id: "opencode",
    label: "OpenCode",
    // --cwd scopes OpenCode's project detection to the workspace (the spike
    // relied on it); session/new's cwd alone is not guaranteed to set it.
    command: "opencode",
    args: ["acp", "--cwd", "${workspace}"],
    env: {},
    authHint: "Run `opencode auth login` in a terminal on this machine.",
    // OpenCode scopes sessions to the project directory (the spawn above
    // pins it via --cwd), so the resume runs from the workspace too.
    resumeCommand: "cd ${workspace} && opencode --session ${sessionId}",
    mcpRegistration: "opencode-config",
  },
  {
    id: "devin",
    label: "Devin",
    // `devin acp` speaks JSON-RPC over stdio and is meant to be spawned by a
    // client, never run interactively. No `--cwd` equivalent exists: the
    // session's cwd (session/new) is what scopes its project detection.
    command: "devin",
    args: ["acp"],
    env: {},
    // `command -v devin` is the whole story here (unlike claude-code's
    // bundled adapter): the binary IS the harness. A build too old for the `acp` subcommand
    // can't be told apart by probing — devin parses an unknown subcommand as
    // a path argument and still exits 0 printing help — so that check is
    // left to fail loudly at spawn.
    authHint: "Run `devin auth login` in a terminal on this machine.",
    // Sessions live in devin's own store keyed by cwd (`devin list` is
    // per-directory), so the resume runs from the workspace.
    resumeCommand: "cd ${workspace} && devin --resume ${sessionId}",
    mcpRegistration: "devin-config",
  },
  {
    id: "gemini-cli",
    label: "Gemini CLI",
    command: "gemini",
    args: ["--experimental-acp"],
    env: {},
    authHint: "Run `gemini` once in a terminal to sign in.",
    // No capability-matrix row for gemini yet — don't assume pass-through.
    mcpRegistration: "none",
  },
];

/**
 * Per-machine override of a built-in harness, or the settings row for a
 * fully custom entry (`CustomHarnessEntrySchema` below). Deliberately just
 * command/args/env — model/provider selection (Vertex, Bedrock, a specific
 * model id, ...) is not a distinct schema concept, it's expressed through
 * `env`/`args` like everything else spawn-config already is. A settings UI
 * may offer curated presets that fill in known env vars, but that curation
 * lives in the UI layer, not here.
 */
export const HarnessOverrideSchema = z.object({
  /** Matches a BUILT_IN_HARNESSES id to override, or a custom entry's id. */
  id: z.string().min(1),
  enabled: z.boolean().default(true),
  /** Absent = inherit the built-in's command. */
  command: z.string().optional(),
  /** Absent = inherit; present = replaces the built-in's args, not merged. */
  args: z.array(z.string()).optional(),
  /** Absent = inherit; present = merged over the built-in's env. */
  env: z.record(z.string()).optional(),
  /** Absent = inherit the built-in's probe (or the `command -v` default). */
  probeCommand: z.string().optional(),
  /** Absent = inherit the built-in's resume template (if any). */
  resumeCommand: z.string().optional(),
});

export type HarnessOverride = z.infer<typeof HarnessOverrideSchema>;

/**
 * A material override actually customizes the harness (spawn, probe, or
 * resume template). An enabled-only row is bookkeeping (the on/off switch),
 * NOT a customization — it must not mark the harness "customized" in
 * settings, and it must not exempt it from discovery filtering in pickers.
 */
export function isMaterialOverride(override: HarnessOverride): boolean {
  return (
    override.command !== undefined ||
    override.args !== undefined ||
    override.env !== undefined ||
    override.probeCommand !== undefined ||
    override.resumeCommand !== undefined
  );
}

/**
 * A fully custom harness entry — no built-in counterpart. `mcpRegistration`
 * defaults to "none" (no capability-matrix row exists for an id Metrists has
 * never seen); the explicit opt-in lets a custom entry claim pass-through
 * registration, surfaced with a warning in settings rather than silently.
 */
export const CustomHarnessEntrySchema = HarnessDefinitionSchema.omit({
  mcpRegistration: true,
}).extend({
  mcpRegistrationOverride: z
    .enum(["session-new", "opencode-config", "devin-config", "none"])
    .default("none"),
  enabled: z.boolean().default(true),
});

export type CustomHarnessEntry = z.infer<typeof CustomHarnessEntrySchema>;

/** One probe result per harness id, refreshed by a discovery scan. */
export const HarnessDiscoveryResultSchema = z.object({
  harnessId: z.string(),
  found: z.boolean(),
  /** Absolute path from `command -v`, when found. */
  resolvedPath: z.string().optional(),
  /** Epoch ms. */
  probedAt: z.number(),
});

export type HarnessDiscoveryResult = z.infer<
  typeof HarnessDiscoveryResultSchema
>;

/**
 * Picker visibility: hide built-ins whose binary discovery affirmatively
 * did NOT find (Parsa, 2026-07-15 — an uninstalled harness in the picker is
 * a dead end that fails at spawn). MATERIALLY customized entries — an
 * override that changes command/args/env/probe, and all custom entries —
 * stay visible regardless: the user knows better than the probe. An
 * enabled-only override does NOT exempt (flipping the settings switch is
 * not a claim the binary exists — pointing the command somewhere is). No
 * discovery data for an id (scan never ran, or a new harness) leaves it
 * visible.
 */
export function filterDiscoveredHarnesses(
  effective: HarnessDefinition[],
  overrides: Record<string, HarnessOverride>,
  custom: CustomHarnessEntry[],
  discovery: Record<string, HarnessDiscoveryResult>,
): HarnessDefinition[] {
  const customIds = new Set(custom.map((entry) => entry.id));
  return effective.filter((harness) => {
    const override = overrides[harness.id];
    return (
      (override !== undefined && isMaterialOverride(override)) ||
      customIds.has(harness.id) ||
      discovery[harness.id]?.found !== false
    );
  });
}

/**
 * What the last discovery scan concluded about one harness. Distinct from
 * `filterDiscoveredHarnesses`, which DROPS undiscovered built-ins because a
 * picker must not offer a dead end: a status list has the opposite duty and
 * must keep every row, so "we couldn't check" stays visibly different from
 * "it isn't installed". `unknown` is the honest answer whenever no result
 * exists for the id — the scan never ran (fresh install, first frames), the
 * probe itself failed (browser adapter, Windows, shell timeout — see
 * `discoverHarnesses`'s null return), or the harness is newer than the
 * stored results.
 */
export type HarnessAvailability = "found" | "missing" | "unknown";

/** One harness paired with what discovery found out about it. */
export interface ProbedHarness {
  harness: HarnessDefinition;
  availability: HarnessAvailability;
  /** Absolute path from the probe, when found. */
  resolvedPath?: string;
  /** Epoch ms of the scan that produced this row. */
  probedAt?: number;
}

/**
 * Every effective harness with its probe verdict attached, for surfaces that
 * report readiness rather than offer a choice (the welcome screen's harness
 * list). Order follows `resolveEffectiveHarnesses` — built-ins first, then
 * custom entries.
 *
 * A materially customized entry gets no special treatment here, unlike in
 * `filterDiscoveredHarnesses`: `candidateProbeEntries` probes the OVERRIDE's
 * command, so a `found: false` on a customized row is a real answer about
 * the binary the user actually pointed at, and reporting it as anything else
 * would hide the one thing this list exists to show.
 */
export function describeProbedHarnesses(
  overrides: Record<string, HarnessOverride>,
  custom: CustomHarnessEntry[],
  discovery: Record<string, HarnessDiscoveryResult>,
  builtIns: readonly HarnessDefinition[] = BUILT_IN_HARNESSES,
): ProbedHarness[] {
  return resolveEffectiveHarnesses(overrides, custom, builtIns).map((harness) => {
    const result = discovery[harness.id];
    if (!result) return { harness, availability: "unknown" as const };
    return {
      harness,
      availability: result.found ? ("found" as const) : ("missing" as const),
      resolvedPath: result.resolvedPath,
      probedAt: result.probedAt,
    };
  });
}

/**
 * Validate a raw `overrides` KV value (kv.json is a plain on-disk file —
 * corrupt or hand-edited rows are dropped, never spawned).
 */
export function parseHarnessOverrides(
  raw: unknown,
): Record<string, HarnessOverride> {
  if (raw === null || typeof raw !== "object") return {};
  const overrides: Record<string, HarnessOverride> = {};
  for (const [id, row] of Object.entries(raw)) {
    const parsed = HarnessOverrideSchema.safeParse(row);
    if (parsed.success) overrides[id] = parsed.data;
  }
  return overrides;
}

/** Validate a raw `discovery` KV value; invalid rows are dropped. */
export function parseHarnessDiscovery(
  raw: unknown,
): Record<string, HarnessDiscoveryResult> {
  if (raw === null || typeof raw !== "object") return {};
  const results: Record<string, HarnessDiscoveryResult> = {};
  for (const [id, row] of Object.entries(raw)) {
    const parsed = HarnessDiscoveryResultSchema.safeParse(row);
    if (parsed.success) results[id] = parsed.data;
  }
  return results;
}

/** Validate a raw `custom` KV value; invalid rows are dropped. */
export function parseCustomHarnessEntries(raw: unknown): CustomHarnessEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => {
    const parsed = CustomHarnessEntrySchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * Resolve the effective, spawnable harness list from built-ins plus
 * per-machine settings: overrides shallow-merge onto their matching
 * built-in (dropping it if disabled), then enabled custom entries are
 * appended. Discovery results are NOT consulted here — an override can
 * point at a binary discovery hasn't (yet) confirmed exists, and the user's
 * explicit configuration wins; "found on this machine" is surfaced
 * separately in the settings UI.
 */
export function resolveEffectiveHarnesses(
  overrides: Record<string, HarnessOverride>,
  custom: CustomHarnessEntry[],
  /** The built-ins of this build: the desktop's dev build adds its mock. */
  builtIns: readonly HarnessDefinition[] = BUILT_IN_HARNESSES,
): HarnessDefinition[] {
  const effective: HarnessDefinition[] = [];

  for (const builtin of builtIns) {
    const override = overrides[builtin.id];
    if (!override) {
      effective.push(builtin);
      continue;
    }
    if (override.enabled === false) {
      continue;
    }
    effective.push({
      ...builtin,
      command: override.command ?? builtin.command,
      args: override.args ?? builtin.args,
      env: override.env ? { ...builtin.env, ...override.env } : builtin.env,
      probeCommand: override.probeCommand ?? builtin.probeCommand,
      resumeCommand: override.resumeCommand ?? builtin.resumeCommand,
    });
  }

  for (const entry of custom) {
    if (entry.enabled === false) continue;
    effective.push({
      ...entry,
      mcpRegistration: entry.mcpRegistrationOverride,
    });
  }

  return effective;
}
