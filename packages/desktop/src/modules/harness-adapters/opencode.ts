import {
  ACP_USAGE,
  NO_PREP,
  OPENCODE_TOOL_PREFIX,
  isStdioMcpServer,
  type HarnessCatalog,
  type HarnessAdapter,
  type StdioMcpServer,
} from "./adapter";

/**
 * OpenCode (`opencode acp`).
 *
 * "opencode-config": inject the server as `OPENCODE_CONFIG_CONTENT` —
 * inline JSON OpenCode merges last, on top of the user's own global /
 * `OPENCODE_CONFIG` / project configs (merge order verified against
 * opencode 1.18.15, MET-65). A value instead of a file: nothing lands in
 * the workspace, nothing to clean up, and browser transports carry it as
 * plain env (the embedded relay command is already worker-local, so no
 * path rewriting).
 */
export const openCodeAdapter: HarnessAdapter = {
  onInvoke: async ({ mcpServer, harnessEnv }) => {
    if (!isStdioMcpServer(mcpServer)) return NO_PREP;
    const config = deepMergeConfigs(
      parseConfigObject(harnessEnv.OPENCODE_CONFIG_CONTENT),
      {
        $schema: "https://opencode.ai/config.json",
        mcp: {
          [mcpServer.name]: {
            type: "local",
            command: [mcpServer.command, ...mcpServer.args],
            enabled: true,
            environment: envRecord(mcpServer),
          },
        },
      },
    );
    return {
      ...NO_PREP,
      env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) },
    };
  },
  // `/compact` runs within its turn, reported as ACP `compaction_update`s
  // to a client that takes them (probed on 2.2.5).
  compaction: { command: "compact" },
  // Not by session: OpenCode keeps every ACP session in its history and
  // can't delete one (spike: 430 → 431), so its models come from
  // `opencode models` and its commands only from the user's own sessions.
  async discoverCatalog(io) {
    const listed = await io.runHarness(["models"]);
    if (!listed || listed.exitCode !== 0) return null;
    return parseOpenCodeModels(listed.stdout);
  },
  // Cost on `usage_update`; no account limits.
  reporting: { cost: true, limits: false },
  toolNamePrefixes: [OPENCODE_TOOL_PREFIX],
  // Input excludes cache already; one row for the session's model.
  usage: ACP_USAGE,
  // Brand mark is two-tone; drawn monochrome (currentColor + opacity) so
  // it themes like the rest.
  logo: {
    viewBox: "0 0 240 300",
    paths: [
      { d: "M180 240H60V120H180V240Z", opacity: 0.45 },
      { d: "M180 60H60V240H180V60ZM240 300H0V0H240V300Z" },
    ],
  },
};

/** The ACP env list as a plain record, the shape config files want. */
function envRecord(server: StdioMcpServer): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const entry of server.env ?? []) environment[entry.name] = entry.value;
  return environment;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A harness env override may carry its own config content; ours layers on
 *  top rather than clobbering it. Unparseable content degrades to `{}` —
 *  the harness itself would reject it too. */
function parseConfigObject(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Layer `overlay` onto `base` with OpenCode's own config-merge semantics
 * (`mergeConfigConcatArrays`): objects merge recursively, arrays concatenate,
 * scalars from the overlay win — so neither side's nested keys (e.g. the
 * `mcp` map) clobber the other's.
 */
function deepMergeConfigs(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    const existing = merged[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      merged[key] = deepMergeConfigs(existing, value);
    } else if (Array.isArray(existing) && Array.isArray(value)) {
      merged[key] = [...existing, ...value];
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

/**
 * `opencode models`: one `provider/model` per line, as a model option shaped
 * like the one an OpenCode session reports (id `model`), so a picker reads
 * both alike. Lines that aren't a model id (a banner, a warning) are
 * skipped; none at all is "not found", never an empty list. Which model a
 * new session starts on isn't listed, so the first stands in.
 */
export function parseOpenCodeModels(stdout: string): HarnessCatalog | null {
  const models = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[\w.-]+\/\S+$/.test(line));
  if (models.length === 0) return null;
  return {
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: models[0],
        options: models.map((model) => ({ value: model, name: model })),
      },
    ],
    commands: null,
  };
}
