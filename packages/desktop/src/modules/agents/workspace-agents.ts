/**
 * The agents in core: `core.agents` is the facade (agents.ts) over a
 * runtime built here from what core hands it, and `core.workspace(ws).agents`
 * is that workspace's handle on it.
 *
 * A workspace's TaskManager is created lazily by its first task; this
 * module owns its end. Closing the workspace disposes every live task, and
 * rows with a session demote to "restored" so the next open can revive them
 * (MET-54).
 */
import { defineModule } from "@notefig/core";
import { createAgentRuntime } from "./agent-service";
import {
  AGENT_KV_NAMESPACE,
  createAgents,
  type AgentsApi,
  type AgentWorkspaceHandle,
} from "./agents";
import { agentRuntimeConnection } from "./tunnel/require-connection";
import { PROJECT_APPROVAL_NAMESPACE } from "./agent-permissions";
import { agentStoreModule } from "./agent-collections";
import { kvModule } from "@/modules/kv";
import { tabsModule } from "@/modules/tabs";
import { documentsModule } from "@/modules/documents";
import { layoutModule } from "@/modules/layout";
import { editorsModule } from "@/modules/editors";
import { harnessAdaptersModule } from "@/modules/harness-adapters";
import { harnessesModule } from "./harnesses";
import { platformModule } from "@/core/services";

declare module "@notefig/core" {
  interface CoreModules {
    agents: AgentsApi;
  }
  interface WorkspaceModules {
    agents: AgentWorkspaceHandle;
  }
}

export const workspaceAgentsModule = defineModule({
  name: "agents",
  needs: [
    agentStoreModule,
    kvModule,
    platformModule,
    tabsModule,
    documentsModule,
    layoutModule,
    editorsModule,
    harnessAdaptersModule,
    harnessesModule,
  ],
  register: (ctx) => {
    const store = ctx.use("agentStore");
    const kv = ctx.use("kv");
    const { proc, fs } = ctx.use("platform");
    const documents = ctx.use("documents");
    const layout = ctx.use("layout");
    const editors = ctx.use("editors");
    let agents: AgentsApi | null = null;
    const runtime = createAgentRuntime({
      store,
      kv,
      proc,
      fs,
      services: (workspacePath) => {
        const workspace = ctx.workspaceHandle(workspacePath);
        return {
          get files() {
            return workspace.files;
          },
          get sync() {
            return workspace.sync;
          },
          documents,
          layout,
          editors,
        };
      },
      agents: () => agents!,
      hooks: ctx.hooks,
      harnessAdapters: ctx.use("harnessAdapters"),
      harnesses: ctx.use("harnesses"),
    });
    return (agents = createAgents({
      runtime,
      store,
      kv,
      openAgentTab: (taskId) => ctx.use("tabs").openAgent(taskId),
      isOpen: (workspacePath) => ctx.workspaces.isOpen(workspacePath),
      runtimeConnection: agentRuntimeConnection,
      compactCommand: (harnessId) =>
        ctx.use("harnessAdapters").compactCommand(harnessId),
    }));
  },
  boot: (agents, ctx) => {
    // Each workspace's trust answer is read synchronously when a session
    // starts, and whether its project approves on its own when an agent
    // asks for permission, so load them before anyone can click.
    void ctx.use("kv").collection(AGENT_KV_NAMESPACE).preload();
    void ctx.use("kv").collection(PROJECT_APPROVAL_NAMESPACE).preload();
    // Bring persisted task rows in line with this session: rows without a
    // live runtime demote to "restored", rows with no session are dropped.
    void agents.whenReconciled();
  },
  workspace: {
    create: ({ workspace }, agents) => agents.workspace(workspace.path),
    dispose: (_handle, workspace, agents) =>
      agents.disposeWorkspace(workspace.path),
  },
});
