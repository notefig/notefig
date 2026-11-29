/**
 * The agents from React — the app-facing hooks over `modules/agents/`.
 *
 * The rest of the folder is the implementation (service, collections,
 * transports, tools); this file owns the consolidated reactive hooks over
 * `core.agentStore`, so per-task joins (task row, turns, entries, pending
 * permissions) are written once instead of per component. Components reach
 * the facade and the store straight off core (`useCore().agents`).
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useLiveQuery, eq, and, inArray } from "@tanstack/react-db";
import {
  buildHarnessResumeCommand,
  transcriptRows,
  type HarnessDefinition,
  type ProbedHarness,
  type TranscriptRow,
} from "@notefig/shared/agent";
import { workspaceKey } from "@/utils/path";
import { getDesktopOs } from "@/utils/platform";
import i18n from "@/utils/intl";
import {
  type AgentStore,
  type AgentTaskRow,
  type AgentTurn,
  type AgentEntry,
  type AgentPermissionRequestRow,
} from "@/modules/agents/agent-collections";
import type { AgentsApi } from "@/modules/agents/agents";
import {
  harnessDefinition,
  harnessLabel,
  harnessSettingsRows,
  pickableHarnesses,
  probedHarnesses,
  type HarnessRow,
  type HarnessSettingsRow,
} from "@/modules/agents/harness-settings";
import type { HarnessCatalog } from "@/modules/harness-adapters";
import { useCore } from "@notefig/core/react";

export type {
  AgentTaskRow,
  AgentTaskStatus,
  AgentTurn,
  AgentTurnStatus,
  AgentEntry,
  AgentEntryType,
  AgentPermissionRequestRow,
} from "@/modules/agents/agent-collections";
import { APP_BUILT_IN_HARNESSES } from "./mock-mode";
import { COMPACT_SUGGESTED_AT, contextFill, offersCompact } from "./compaction";

/** The task's collection row; undefined until it exists (or after deletion). */
export function useTaskRow(taskId: string): AgentTaskRow | undefined {
  const { agentStore: store } = useCore();
  const { data = [] } = useLiveQuery(
    (q) =>
      q
        .from({ task: store.tasks })
        .where(({ task }) => eq(task.taskId, taskId)),
    [taskId],
  );
  return data[0];
}

/** A session's context compaction as its composer offers it: how full the
 *  context is, whether that is full enough to suggest compacting, and
 *  whether the session can compact now (its harness's command, offered by
 *  the session, nothing compacting already). */
export function useSessionCompaction(taskId: string): {
  fill: number | null;
  suggested: boolean;
  canCompact: boolean;
  compaction: AgentTaskRow["compaction"];
} {
  const { harnessAdapters } = useCore();
  const row = useTaskRow(taskId);
  const fill = contextFill(row);
  const offered = offersCompact(row, row ? harnessAdapters.compactCommand(row.harnessId) : null);
  return {
    fill,
    suggested: fill !== null && fill >= COMPACT_SUGGESTED_AT,
    canCompact: offered && row?.compaction?.status !== "compacting",
    compaction: row?.compaction,
  };
}

/** Task rows for a set of ids (e.g. the open agent tabs). */
export function useAgentTaskRowsById(taskIds: string[]): AgentTaskRow[] {
  const { agentStore: store } = useCore();
  const { data = [] } = useLiveQuery(
    (q) =>
      taskIds.length === 0
        ? undefined
        : q
            .from({ task: store.tasks })
            .where(({ task }) => inArray(task.taskId, taskIds)),
    [...taskIds],
  );
  return data;
}

/** The turns whose `field` equals `value`, live. */
function useTurnsWhere<K extends "taskId" | "status">(
  field: K,
  value: AgentTurn[K],
): AgentTurn[] {
  const { agentStore: store } = useCore();
  const { data = [] } = useLiveQuery(
    (q) =>
      q.from({ turn: store.turns }).where(({ turn }) => eq(turn[field], value)),
    [field, value],
  );
  return data;
}

/** All turns of a task (unsorted — order by turnId/status at the call site). */
export function useTaskTurns(taskId: string): AgentTurn[] {
  return useTurnsWhere("taskId", taskId);
}

/** All transcript entries of a task. */
export function useTaskEntries(taskId: string): AgentEntry[] {
  const { agentStore: store } = useCore();
  const { data = [] } = useLiveQuery(
    (q) =>
      q
        .from({ entry: store.entries })
        .where(({ entry }) => eq(entry.taskId, taskId)),
    [taskId],
  );
  return data;
}

/**
 * A restored session comes back when its tab is shown: the dock mounts only
 * the selected tab, so this runs on open and on selection, and session/load
 * streams the history back into the transcript (MET-54). It waits until
 * the session can start (`agents.canStart`) — on the web, a machine to run
 * it — and comes back once it can. A delete while it starts stops it
 * (MET-288).
 */
export function useReviveWhenShown(task: AgentTaskRow | undefined): void {
  const { agents } = useCore();
  const harnessId = task?.harnessId;
  const canStart = useSyncExternalStore(
    (listener) => agents.onCanStartChange(listener),
    () => harnessId !== undefined && agents.canStart(harnessId),
  );
  const taskId = task?.taskId;
  const restored = task?.status === "restored";
  useEffect(() => {
    if (taskId && restored && canStart) agents.task(taskId).revive();
  }, [agents, taskId, restored, canStart]);
}

/** A task's transcript as it reads: entries in order, each failed turn's
 *  error after it, queued prompts and turn usage marked
 *  (`transcriptRows`). */
export function useTranscript(taskId: string): TranscriptRow[] {
  const entries = useTaskEntries(taskId);
  const turns = useTaskTurns(taskId);
  return useMemo(() => transcriptRows(entries, turns), [entries, turns]);
}

/**
 * The task's pending permission requests, oldest first (ids sort
 * chronological: `taskId_perm_N`) — `[0]` is the head to render.
 */
export function usePendingPermissions(
  taskId: string,
): AgentPermissionRequestRow[] {
  const { agentStore: store } = useCore();
  const { data = [] } = useLiveQuery(
    (q) =>
      q
        .from({ req: store.permissionRequests })
        .where(({ req }) =>
          and(eq(req.taskId, taskId), eq(req.status, "pending")),
        ),
    [taskId],
  );
  return useMemo(
    () => [...data].sort((a, b) => (a.id < b.id ? -1 : 1)),
    [data],
  );
}

/**
 * One workspace task with the derived state the session pickers render.
 * Owned by the sidebar sessions panel; kept as a shared hook so any future
 * session picker can't drift in ordering or status derivation.
 */
export type AgentTaskMeta = {
  task: AgentTaskRow;
  /** Turns still waiting behind the current one (status === "queued"). */
  queuedCount: number;
  isRunning: boolean;
  needsAuth: boolean;
  isError: boolean;
  /** Revival failed — the harness no longer has this session (MET-54). */
  isUnavailable: boolean;
};

/**
 * True once the storage-backed tasks collection has completed its boot load
 * (MET-54) — gates layout tab pruning so restored sessions' tabs aren't
 * dropped while the read is in flight. preload() is idempotent and resolves
 * once the first sync lands.
 */
export function useAgentTasksReady(): boolean {
  const { agentStore: store } = useCore();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void store.tasks.preload().finally(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [store]);
  return ready;
}

/**
 * The workspace's tasks ordered by last activity (updatedAt desc, taskId as
 * tiebreak — descending ids = newest-created first), each joined with its
 * queued-turn count. Rows are matched by `workspaceKey`, the one identity
 * every registry uses, so a respelled path (trailing slash, Windows case)
 * still finds its sessions.
 */
export function useAgentTaskList(workspacePath: string): AgentTaskMeta[] {
  const key = workspaceKey(workspacePath);
  const tasks = useAllTasks();
  const queuedTurns = useTurnsWhere("status", "queued");

  return useMemo(
    () =>
      tasks
        .filter((task) => workspaceKey(task.workspacePath) === key)
        .sort(byLastActivity)
        .map((task) => toTaskMeta(task, countQueuedByTask(queuedTurns))),
    [tasks, queuedTurns, key],
  );
}

/**
 * Every task across every open workspace, last activity first — the
 * Everything view's session list. Same shape and ordering as the
 * per-workspace list, so the two pickers never disagree.
 */
export function useAgentSessionList(limit: number): AgentTaskMeta[] {
  const tasks = useAllTasks();
  const queuedTurns = useTurnsWhere("status", "queued");
  return useMemo(
    () =>
      [...tasks]
        .sort(byLastActivity)
        .slice(0, limit)
        .map((task) => toTaskMeta(task, countQueuedByTask(queuedTurns))),
    [tasks, queuedTurns, limit],
  );
}

function useAllTasks(): AgentTaskRow[] {
  const { agentStore: store } = useCore();
  const { data = [] } = useLiveQuery((q) => q.from({ task: store.tasks }));
  return data;
}

/** updatedAt desc, taskId as tiebreak (descending ids = newest-created first). */
function byLastActivity(a: AgentTaskRow, b: AgentTaskRow): number {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return a.taskId < b.taskId ? -1 : 1;
}

function countQueuedByTask(queuedTurns: AgentTurn[]): Map<string, number> {
  const queuedByTask = new Map<string, number>();
  for (const turn of queuedTurns) {
    queuedByTask.set(turn.taskId, (queuedByTask.get(turn.taskId) ?? 0) + 1);
  }
  return queuedByTask;
}

function toTaskMeta(
  task: AgentTaskRow,
  queuedByTask: Map<string, number>,
): AgentTaskMeta {
  return {
    task,
    queuedCount: queuedByTask.get(task.taskId) ?? 0,
    isRunning: task.status === "running",
    needsAuth: !!task.authRequired,
    isError: task.status === "error",
    isUnavailable: task.status === "unavailable",
  };
}

function isWorking(task: AgentTaskRow): boolean {
  return task.status === "running" || task.status === "starting";
}

/**
 * The actions a session row can offer, derived from the task in one place —
 * consumers never join task rows with harness config or interpret status
 * enums themselves.
 */
export type AgentSessionActions = {
  /** The raw ACP session id (harness-minted, NOT taskId); null until the
   *  session handshake has completed. */
  sessionId: string | null;
  /** Refresh is a between-turns action only: mid-turn the session can't be
   *  reloaded (and the fork hazard says it must not be); "starting" is
   *  already a load in flight, and error/unavailable have no live session
   *  worth re-reading. */
  canRefresh: boolean;
  /** Terminal resume command from the harness's `resumeCommand` template
   *  (per-machine overrides included). `supported: false` — the harness
   *  declares no template: hide the control. `command: null` while
   *  supported — no session id yet: disable it. */
  resume: { supported: boolean; command: string | null };
};

export function useSessionActions(task: AgentTaskRow): AgentSessionActions {
  // As configured, whether or not the pickers offer it now (disabled or
  // undiscovered), so its sessions keep their affordances.
  const rows = useHarnessRows();
  const harness = useMemo(
    () =>
      harnessDefinition(rows, task.harnessId) ??
      APP_BUILT_IN_HARNESSES.find((builtIn) => builtIn.id === task.harnessId),
    [rows, task.harnessId],
  );
  const sessionId = task.sessionId ?? null;
  return {
    sessionId,
    canRefresh:
      task.status === "idle" ||
      task.status === "cancelled" ||
      task.status === "restored",
    resume:
      harness?.resumeCommand === undefined
        ? { supported: false, command: null }
        : {
            supported: true,
            command: sessionId
              ? buildHarnessResumeCommand(
                  harness,
                  {
                    sessionId,
                    workspacePath: task.workspacePath,
                  },
                  // The copy target is the user's default terminal:
                  // PowerShell on Windows, a POSIX shell elsewhere.
                  getDesktopOs() === "windows" ? "powershell" : "posix",
                )
              : null,
          },
  };
}

/**
 * Running/starting task counts per workspaceKey — the close-workspace
 * confirmation reads this.
 */
export function useRunningTaskCounts(): Map<string, number> {
  const { agentStore: store } = useCore();
  const { data: tasks = [] } = useLiveQuery((q) =>
    q.from({ task: store.tasks }),
  );
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (!isWorking(task)) continue;
      const key = workspaceKey(task.workspacePath);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [tasks]);
}

/**
 * A session row's status note, or null when it has none. Priority: sign-in
 * blocks everything else > live activity (running/queued) > failure.
 * Uses the i18n instance directly (not useTranslation) so it stays a pure
 * function callable from any consumer; consumers re-render on language
 * change through their own useTranslation subscriptions.
 */
export function describeTaskMeta(meta: AgentTaskMeta): string | null {
  if (meta.needsAuth) return i18n.t("agentNeedsSignIn");
  if (meta.isRunning) {
    return meta.queuedCount > 0
      ? i18n.t("agentRunningQueued", { count: meta.queuedCount })
      : i18n.t("agentRunning");
  }
  if (meta.queuedCount > 0) {
    return i18n.t("agentQueuedCount", { count: meta.queuedCount });
  }
  if (meta.isError) return i18n.t("agentFailed");
  if (meta.isUnavailable) return i18n.t("agentSessionUnavailable");
  // "restored" deliberately gets no special label — a restored session is a
  // normal session whose runtime just hasn't spawned yet (MET-54). Nothing
  // to say: each list trails what suits it (the sidebar, a time ago).
  return null;
}

const NO_HARNESS_ROWS: HarnessRow[] = [];

/** Every harness row (`core.harnesses.collection`), live; none while they
 *  load, which every view reads as the built-ins, stock. */
function useHarnessRows(): HarnessRow[] {
  const { harnesses } = useCore();
  const { data } = useLiveQuery(
    (q) => q.from({ harness: harnesses.collection }),
    [harnesses],
  );
  return data ?? NO_HARNESS_ROWS;
}

/** What the pickers offer, live (`pickableHarnesses`). Not tunnel-aware:
 *  `useActiveHarnesses` narrows it to what a paired worker has. */
export function usePickableHarnesses(): HarnessDefinition[] {
  const rows = useHarnessRows();
  return useMemo(() => pickableHarnesses(rows), [rows]);
}

/**
 * Every configured harness with the startup scan's verdict attached —
 * the readiness view, as opposed to `usePickableHarnesses`'s pickable one.
 * Nothing here spawns or connects: it reads the verdicts the launch scan
 * already recorded, and stays correct as that scan lands.
 *
 * Deliberately NOT tunnel-aware. The welcome screen runs before any
 * workspace exists, so there is no worker to ask; on web the local probe
 * can't run at all and every row simply reports "unknown", which the UI
 * renders as an absence rather than a claim.
 */
export function useProbedHarnesses(): ProbedHarness[] {
  const rows = useHarnessRows();
  return useMemo(() => probedHarnesses(rows), [rows]);
}

/** Every harness as the settings list shows it, live. */
export function useHarnessSettingsRows(): HarnessSettingsRow[] {
  const rows = useHarnessRows();
  return useMemo(() => harnessSettingsRows(rows), [rows]);
}

/** A harness's display name by id, live: a renamed custom entry shows its
 *  new name without a reload. */
export function useHarnessLabels(): (harnessId: string) => string {
  const rows = useHarnessRows();
  return useMemo(
    () => (harnessId: string) => harnessLabel(rows, harnessId),
    [rows],
  );
}

/** What a harness offers, live, from its row: its settings (the model
 *  among them) and its commands. Null halves are not known yet. */
export function useHarnessCatalog(
  harnessId: string,
): HarnessCatalog & { loading: boolean } {
  const { harnesses } = useCore();
  const { data, isLoading } = useLiveQuery(
    (q) =>
      q
        .from({ harness: harnesses.collection })
        .where(({ harness }) => eq(harness.id, harnessId)),
    [harnesses, harnessId],
  );
  const catalog = data?.[0]?.catalog;
  return {
    configOptions: catalog?.configOptions ?? null,
    commands: catalog?.commands ?? null,
    loading: isLoading,
  };
}
