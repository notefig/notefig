/**
 * Harness adapters — `core.harnessAdapters`: everything one harness does
 * differently from another, reached through one module instead of id
 * checks and vendor `_meta` reads spread across the agent subsystem
 * (MET-220). The seams move in one at a time; so far, how each harness is
 * handed the app's MCP tools and what it reports about usage.
 */
import {
  type HarnessDefinition,
  type McpRegistrationMode,
} from "@notefig/shared/agent";
import { defineModule } from "@notefig/core";
import { platformModule } from "@/core/services";
import { harnessesModule, type HarnessesApi } from "@/modules/agents/harnesses";
import {
  KNOWN_TOOL_PREFIXES,
  NO_REPORTING,
  type HarnessAdapter,
  type HarnessMark,
  type UsageReporting,
} from "./adapter";
import {
  claudeCodeAdapter,
  claudeLimits,
  claudeModelRows,
  claudeUpdateModel,
} from "./claude-code";
import {
  DEVIN_CLIENT_META,
  devinAdapter,
  devinAgentOf,
  devinToolNameOf,
  devinUsageByMeta,
} from "./devin";
import { geminiCliAdapter } from "./gemini-cli";
import { openCodeAdapter } from "./opencode";
import { APP_BUILT_IN_HARNESSES } from "@/modules/agents/mock-mode";

/** A custom harness — settings data, no code of its own — registers the
 *  app's tools the way its mode names (by its `mcpRegistrationOverride`),
 *  borrowing only that from the built-in whose mode it is. It declares
 *  nothing it reports (what it has sent is the only evidence) and has no
 *  brand mark. What it sends is read in every known vendor's shape, so a
 *  custom entry running a known adapter (Devin under another id, a fork of
 *  claude-agent-acp) still counts usage, tags subagents, names its tool
 *  calls and shows limits the way it does. */
function customAdapter(registersLike: HarnessAdapter): HarnessAdapter {
  return {
    onInvoke: registersLike.onInvoke,
    reporting: NO_REPORTING,
    toolNamePrefixes: KNOWN_TOOL_PREFIXES,
    toolNameOf: devinToolNameOf,
    clientMeta: DEVIN_CLIENT_META,
    usage: {
      ...devinUsageByMeta,
      modelRows: claudeModelRows,
      updateModel: claudeUpdateModel,
    },
    agentOf: devinAgentOf,
    limits: claudeLimits,
  };
}

const CUSTOM_ADAPTERS: Record<McpRegistrationMode, HarnessAdapter> = {
  "session-new": customAdapter(claudeCodeAdapter),
  "opencode-config": customAdapter(openCodeAdapter),
  "devin-config": customAdapter(devinAdapter),
  none: customAdapter(geminiCliAdapter),
};

/** Each built-in harness's own adapter, by its definition's id. The app's
 *  mock harness (`mock-mode.ts`) is a custom harness on Claude's wire that
 *  compacts the way Claude does (its `/compact` scenario). */
const BUILT_IN_ADAPTERS = new Map<string, HarnessAdapter>([
  ["claude-code", claudeCodeAdapter],
  ["opencode", openCodeAdapter],
  ["devin", devinAdapter],
  ["gemini-cli", geminiCliAdapter],
  ["mock", { ...CUSTOM_ADAPTERS["session-new"], compaction: { command: "compact" } }],
]);

/** A harness id's brand mark: a built-in's own; none for a custom harness
 *  or an id whose entry is gone (its sessions keep the raw id). Static, so
 *  views outside core (the marketing site) draw it too. */
export function harnessLogo(harnessId: string): HarnessMark | undefined {
  return BUILT_IN_ADAPTERS.get(harnessId)?.logo;
}

export interface HarnessAdaptersApi {
  /** The adapter for a harness: a built-in's own, else — a custom harness —
   *  the one its registration mode names. */
  adapterFor(harness: HarnessDefinition): HarnessAdapter;
  /** What `harnessId` reports about usage. `seen` is what its own data
   *  shows — a cost or a limits report already recorded — and counts even
   *  where its adapter says otherwise, since an adapter update can start
   *  sending either; an id with no definition left (a deleted custom entry)
   *  is judged by `seen` alone. */
  reporting(harnessId: string, seen?: Partial<UsageReporting>): UsageReporting;
  /** The command `harnessId` compacts its context with, if it has one. */
  compactCommand(harnessId: string): string | null;
}

export function createHarnessAdapters({
  harnesses,
}: {
  /** The configured definitions, custom entries included. */
  harnesses: Pick<HarnessesApi, "configured">;
}): HarnessAdaptersApi {
  const adapterFor = (harness: HarnessDefinition) =>
    BUILT_IN_ADAPTERS.get(harness.id) ?? CUSTOM_ADAPTERS[harness.mcpRegistration];
  // A built-in switched off in settings is no longer configured, but its
  // sessions still chart and compact.
  const definitionOf = (harnessId: string) =>
    harnesses.configured().find((harness) => harness.id === harnessId) ??
    APP_BUILT_IN_HARNESSES.find((harness) => harness.id === harnessId);
  return {
    adapterFor,
    compactCommand(harnessId) {
      const definition = definitionOf(harnessId);
      return (definition && adapterFor(definition).compaction?.command) || null;
    },
    reporting(harnessId, seen = {}) {
      const definition = definitionOf(harnessId);
      const known = definition ? adapterFor(definition).reporting : NO_REPORTING;
      return {
        cost: known.cost || !!seen.cost,
        limits: known.limits || !!seen.limits,
      };
    },
  };
}

declare module "@notefig/core" {
  interface CoreModules {
    harnessAdapters: HarnessAdaptersApi;
  }
}

export const harnessAdaptersModule = defineModule({
  name: "harnessAdapters",
  // Harnesses: an adapter is resolved from a configured definition, custom
  // entries included. Platform: registering the app's tools writes files,
  // and discovering a harness's models spawns it.
  needs: [platformModule, harnessesModule],
  register: (ctx) =>
    createHarnessAdapters({ harnesses: ctx.use("harnesses") }),
});
