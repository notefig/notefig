/**
 * The agent layer for tests, built from what a test hands in: a store over
 * its own in-memory database, a runtime over fakes, and the facade over
 * both — no module mocks of the platform, nothing shared between tests.
 */
import type { McpEndpoint } from "@notefig/agent";
import { createHooks, type Hooks } from "@notefig/core";
import { createAgentStore, type AgentStore } from "@/modules/agents/agent-collections";
import {
  createAgentRuntime,
  type AgentRuntime,
  type AgentRuntimeDeps,
} from "@/modules/agents/agent-service";
import { createAgents, type AgentsApi, type AgentsDeps } from "@/modules/agents/agents";
import { createDocuments } from "@/modules/documents";
import { createEditors } from "@/modules/editors";
import { createLayout } from "@/modules/layout";
import { createNodeTestDb } from "./node-db";
import { memoryUrlState } from "./test-core";
import { testKv } from "./test-kv";
import type { KvApi } from "@/modules/kv";
import { createHarnessAdapters } from "@/modules/harness-adapters";
import { testHarnesses } from "./test-harnesses";
import { INITIAL_SYNC_STATE } from "@/modules/sync";

/** A fresh, empty agent store. */
export function testAgentStore(): AgentStore {
  return createAgentStore(createNodeTestDb().get());
}

/** A shell that refuses to run anything, as the browser's does. */
export const noShell = () =>
  Promise.reject<never>(new Error("this test runs no shell commands"));

/** An MCP endpoint that carries no traffic: enough for a task to start. */
export function fakeMcpEndpoint(): McpEndpoint {
  return {
    mcpServer: { name: "notefig", command: "notefig", args: [], env: [] },
    start: async () => {},
    onRequest: () => () => {},
    close: async () => {},
  } as unknown as McpEndpoint;
}

export interface TestAgents {
  deps: AgentRuntimeDeps;
  /** The bus the layer announces on; a test listens here. */
  hooks: Hooks;
  store: AgentStore;
  runtime: AgentRuntime;
  agents: AgentsApi;
}

/**
 * The store, runtime and facade, wired as the agents module wires them.
 * Every dependency defaults to a fake a test can override: the fs answers
 * every write and reads empty files, the MCP endpoint is inert, spawning a
 * real transport throws (tasks start through the transport factory a test
 * passes), and the tools' workspace files throw until given.
 */
export function testAgents(
  overrides: Partial<Omit<AgentRuntimeDeps, "kv" | "hooks">> & {
    kv?: KvApi;
    hooks?: Hooks;
  } = {},
  facade: Partial<Omit<AgentsDeps, "runtime" | "store" | "kv">> = {},
): TestAgents {
  const store = overrides.store ?? testAgentStore();
  const kv = overrides.kv ?? testKv();
  const harnesses = testHarnesses({ kv });
  const hooks = overrides.hooks ?? createHooks();
  const fs: AgentRuntimeDeps["fs"] = overrides.fs ?? {
    readFiles: async (paths) => ({
      succeeded: paths.map((path) => ({ path, content: "" })),
      failed: [],
    }),
    writeFiles: async (files) => ({
      succeeded: files.map((file) => file.path),
      failed: [],
    }),
    moveFile: async () => ({ ok: true, value: undefined }),
    getMetadata: async () => ({ succeeded: [], failed: [] }),
  };
  const editors = createEditors();
  const documents = createDocuments({ fs, openFiles: () => [], editors });
  const layout = createLayout(memoryUrlState());
  let agents: AgentsApi | null = null;
  const deps: AgentRuntimeDeps = {
    store,
    kv,
    fs,
    proc: {
      createMcpEndpoint: () => fakeMcpEndpoint(),
      createAgentTransport: () => {
        throw new Error("this test spawns no real agent transport");
      },
      runShellCommand: noShell,
    },
    services: () => ({
      get files(): never {
        throw new Error("no workspace files in this test");
      },
      documents,
      layout,
      editors,
      // Not syncing: nothing is claimed, nothing refused.
      sync: { state: () => INITIAL_SYNC_STATE, claimWrite: async () => null },
      // No widget mounted: a context link resolves its send-time path.
      promptWidgets: { get: () => ({ documentPath: null }) },
    }),
    agents: () => agents!,
    hooks,
    harnessAdapters: createHarnessAdapters({ harnesses }),
    harnesses,
    ...overrides,
  };
  const runtime = createAgentRuntime(deps);
  agents = createAgents({
    runtime,
    store,
    kv,
    openAgentTab: () => {},
    isOpen: () => true,
    runtimeConnection: { connected: () => true, subscribe: () => () => {}, explain: () => {} },
    compactCommand: (harnessId) => createHarnessAdapters({ harnesses }).compactCommand(harnessId),
    ...facade,
  });
  return { deps, hooks, store, runtime, agents };
}
