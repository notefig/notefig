/**
 * Prompt rounds — every prompt-widget turn across the open workspaces, for
 * the sidebar's Everything view.
 *
 * A persisted row per round, written by one global listener: the prompt
 * widgets service announces `widget:round-started` when a widget sends (the
 * turn, the document, the prompt text) and the agent service announces
 * `agent:turn-settled` when the turn ends; nothing on the widget store or
 * the turn rows changes for this. A row that is still "live" when the app
 * comes back up belongs to a turn the previous run never finished — it is
 * settled as cancelled at boot. Read-side, rows join the open set: a
 * closed workspace's rounds stay stored and return when it reopens.
 *
 * A round is also its widget's record (MET-251): which widget sent it, the
 * full prompt, and — snapshotted when it settles — what it left behind
 * (`RoundOutcome`: the answer, the summary, the error, the files it
 * changed). The widget reads its settled face from here, so it reads the
 * same whether the turn ended a second ago or before a restart, and
 * whether or not a session revival has replayed its transcript away —
 * and every list of rounds reads where one stands the way the widget does
 * (`roundStatus`). Settled rounds are kept for a week.
 */
import { createCollection, eq } from "@tanstack/react-db";
import {
  persistedCollectionOptions,
  type PersistedCollectionPersistence,
} from "@tanstack/db-sqlite-persistence-core";
import { type AgentTurn, type AgentTurnStatus } from "@/modules/agents/react";
import type { AgentEntry } from "@notefig/shared/agent";
import {
  deriveRoundOutcome,
  roundStatus,
  type ReviewRangeStore,
  type RoundOutcome,
  type SavedReviewRanges,
  type StoredRound,
  type StoredRoundObservation,
} from "@notefig/widgets";
import type { AgentStore } from "@/modules/agents/agent-collections";
import { type OpenWorkspaceRow } from "@/modules/workspaces";
import i18n from "@/utils/intl";
import { workspaceKey } from "@/utils/path";
import { defineModule, type CoreHookMap, type Hooks } from "@notefig/core";
import { agentStoreModule } from "@/modules/agents/agent-collections";
import { platformModule } from "@/core/services";

export const PROMPT_ROUNDS_COLLECTION_ID = "prompt-rounds";
/** Rows kept in storage across every workspace; the panel shows fewer.
 *  A safety net: a widget's newest round inside the retention window is
 *  never dropped for it. */
export const MAX_PROMPT_ROUNDS = 100;
/** How long a settled round — and with it its widget's done face — is
 *  kept. */
export const PROMPT_ROUND_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** "live" until the turn settles — queued vs running is read off the turn
 *  row while it exists. Once that row is gone the round is over: see
 *  `derivePromptRounds`. */
export type PromptRoundRowStatus =
  "live" | Extract<AgentTurnStatus, "completed" | "cancelled" | "error">;

export interface PromptRoundRow {
  /** The turn id — the row id. */
  turnId: string;
  taskId: string;
  workspaceKey: string;
  documentPath: string;
  /** The prompt as sent, first line. */
  prompt: string;
  status: PromptRoundRowStatus;
  startedAt: number;
  /** When the turn ended; read against the seen timestamps for attention. */
  settledAt?: number;
  /** The widget that sent it. Absent on rows from before MET-251. */
  blobId?: string;
  /** The workspace as the round's own paths spell it. */
  workspacePath?: string;
  /** The prompt as the user typed it, whole and with its directives — what
   *  Edit and Retry put back after a restart. */
  typedPrompt?: string;
  /** What the round left behind, written once when it settles. */
  outcome?: RoundOutcome;
  /** The turn's place among its session's prompts (`AgentTurn.ordinal`),
   *  kept here because turn rows don't outlive the run. */
  ordinal?: number;
  /** Its widget moved on from it (Edit, dismiss, another session): a
   *  question it asked is no longer asked. */
  left?: true;
  /** The ranges this round changed, per document, with the fingerprint of
   *  the document they were mapped onto (see documentFingerprint). */
  changes?: RoundChanges[];
}

export type RoundChanges = {
  documentPath: string;
  fingerprint: string;
  ranges: { from: number; to: number }[];
};

export interface PromptRound {
  turnId: string;
  taskId: string;
  workspacePath: string;
  documentPath: string;
  prompt: string;
  status: AgentTurnStatus;
  startedAt: number;
  /** The widget it was sent from; absent on rows from before MET-251. */
  blobId?: string;
  /** Its widget moved on from it (deleted, dismissed, edited). */
  left?: true;
}

/** The widget a round was sent from; a row from before widgets were
 *  recorded (MET-251) stands alone. */
export const widgetOf = (round: Pick<PromptRound, "blobId" | "turnId">) =>
  round.blobId ?? round.turnId;

/**
 * What the widgets stand for now: a widget's newest round (a reply to its
 * question is the same widget, not a second line), none once the widget
 * left it (deleted, dismissed). A round still moving stays either way: an
 * Edit resent while it runs, and what it asks, still need a line. In the
 * input's order.
 */
export function widgetRounds(rounds: readonly PromptRound[]): PromptRound[] {
  const newest = new Set(newestPerWidget(rounds));
  return rounds.filter((round) => isLiveRound(round) || (newest.has(round) && !round.left));
}

/** Each widget's newest round, in the input's order. */
export function newestPerWidget<
  R extends Pick<PromptRound, "turnId" | "blobId" | "startedAt">,
>(rounds: readonly R[]): R[] {
  const newest = new Map<string, R>();
  for (const round of rounds) {
    const held = newest.get(widgetOf(round));
    if (!held || round.startedAt > held.startedAt) newest.set(widgetOf(round), round);
  }
  return rounds.filter((round) => newest.get(widgetOf(round)) === round);
}

function createPromptRoundsCollection(
  persistence: PersistedCollectionPersistence,
) {
  return createCollection(
    persistedCollectionOptions<PromptRoundRow, string>({
      id: PROMPT_ROUNDS_COLLECTION_ID,
      getKey: (row) => row.turnId,
      persistence,
    }),
  );
}

export type PromptRoundsCollection = ReturnType<
  typeof createPromptRoundsCollection
>;

/** The note per turn status; a completed round has nothing to add. */
const ROUND_META_KEYS: Partial<Record<AgentTurnStatus, string>> = {
  running: "agentRunning",
  queued: "roundQueued",
  cancelled: "roundCancelled",
  error: "agentFailed",
};

/** A round's status note wherever it is listed, or null once it has
 *  completed — each list then trails what suits it. */
export function describePromptRound(
  round: Pick<PromptRound, "status">,
): string | null {
  const key = ROUND_META_KEYS[round.status];
  return key ? i18n.t(key) : null;
}

/** Still moving: in flight or waiting its turn. */
export function isLiveRound(round: Pick<PromptRound, "status">): boolean {
  return round.status === "running" || round.status === "queued";
}

function firstLine(text: string): string {
  return text.trim().split("\n", 1)[0] ?? "";
}

/** `core.promptRounds`: the stored rounds and the listener that keeps
 *  them. */
export interface PromptRoundsApi {
  readonly collection: PromptRoundsCollection;
  /** The listener's start half. */
  recordStarted(
    detail: CoreHookMap["widget:round-started"],
    now?: number,
  ): Promise<void>;
  /** The listener's settle half: only rounds we know are widget rounds. */
  recordSettled(detail: CoreHookMap["agent:turn-settled"]): Promise<void>;
  /** The round's turn runs again: back to live, its old outcome gone. */
  recordRequeued(detail: CoreHookMap["agent:turn-requeued"]): Promise<void>;
  /** Its widget left it. */
  recordLeft(detail: CoreHookMap["widget:round-left"]): Promise<void>;
  /** Its widget came back to it (an undo of its delete). */
  recordReturned(detail: CoreHookMap["widget:round-returned"]): Promise<void>;
  /** Documents moved: the rounds sent from them, and the changes they
   *  made in them, are the new paths'. */
  recordMoved(detail: CoreHookMap["files:moved"]): Promise<void>;
  /** A round still "live" from a previous run never finished: settle it. */
  settleOrphaned(): Promise<void>;
  /** Boot: the one global listener. Returns the unsubscribe. */
  track(): () => void;
  /** Watch a widget's newest round, as the widget reads it. */
  observeNewest(blobId: string, onChange: () => void): StoredRoundObservation;
  /** Where the prompt widgets keep each document's review ranges: on the
   *  rounds that made them. */
  readonly reviewRanges: ReviewRangeStore;
}

export function createPromptRounds({
  persistence,
  turns,
  transcript,
  hooks,
}: {
  persistence: PersistedCollectionPersistence;
  turns: Pick<AgentStore["turns"], "get">;
  /** A turn's entries, read when it settles. */
  transcript: (taskId: string, turnId: string) => AgentEntry[];
  /** Where round starts and settled turns are announced. */
  hooks: Pick<Hooks, "on">;
}): PromptRoundsApi {
  const rounds = createPromptRoundsCollection(persistence);

  /** Keep storage bounded. */
  const prune = async (now: number) => {
    const doomed = roundsToEvict([...rounds.values()], now);
    if (doomed.length === 0) return;
    await rounds.delete(doomed).isPersisted.promise;
  };

  const api: PromptRoundsApi = {
    collection: rounds,
    observeNewest(blobId, onChange) {
      // The newest row is kept until one of the widget's rows changes, and
      // the round read from it until that row does.
      let newest: PromptRoundRow | undefined | null = null;
      let last: { row: PromptRoundRow; round: StoredRound } | undefined;
      const subscription = rounds.subscribeChanges(
        () => {
          newest = null;
          onChange();
        },
        { where: (row) => eq(row.blobId, blobId) },
      );
      return {
        get() {
          if (newest === null) {
            newest = undefined;
            for (const row of rounds.values()) {
              if (row.blobId !== blobId) continue;
              if (!newest || row.startedAt > newest.startedAt) newest = row;
            }
          }
          if (!newest) return undefined;
          if (last?.row !== newest) last = { row: newest, round: storedRoundOf(newest) };
          return last.round;
        },
        destroy: () => subscription.unsubscribe(),
      };
    },
    reviewRanges: {
      async loadAll() {
        await rounds.preload();
        const byDocument = new Map<string, SavedReviewRanges>();
        for (const row of rounds.values()) {
          for (const { documentPath, fingerprint, ranges } of row.changes ?? []) {
            const saved = byDocument.get(documentPath) ?? { fingerprint, changes: [] };
            for (const range of ranges) {
              saved.changes.push({ blobId: row.blobId ?? "", turnId: row.turnId, ...range });
            }
            byDocument.set(documentPath, saved);
          }
        }
        return byDocument;
      },
      save(documentPath, { fingerprint, changes }) {
        const byTurn = new Map<string, { from: number; to: number }[]>();
        for (const { turnId, from, to } of changes) {
          const ranges = byTurn.get(turnId);
          if (ranges) ranges.push({ from, to });
          else byTurn.set(turnId, [{ from, to }]);
        }
        const touched = [...rounds.values()]
          .filter(
            (row) =>
              byTurn.has(row.turnId) ||
              row.changes?.some((c) => c.documentPath === documentPath),
          )
          .map((row) => row.turnId);
        if (touched.length === 0) return;
        void rounds
          .update(touched, (drafts) => {
            for (const draft of drafts) {
              const others = (draft.changes ?? []).filter(
                (c) => c.documentPath !== documentPath,
              );
              const ranges = byTurn.get(draft.turnId);
              draft.changes = ranges
                ? [...others, { documentPath, fingerprint, ranges }]
                : others;
            }
          })
          .isPersisted.promise.catch((error) => {
            console.error("Failed to save review ranges:", error);
          });
      },
      forget(blobId) {
        const held = [...rounds.values()]
          .filter((row) => row.blobId === blobId && row.changes?.length)
          .map((row) => row.turnId);
        if (held.length === 0) return;
        void rounds
          .update(held, (drafts) => {
            for (const draft of drafts) draft.changes = [];
          })
          .isPersisted.promise.catch((error) => {
            console.error("Failed to forget review ranges:", error);
          });
      },
    },
    async recordStarted(detail, now = Date.now()) {
      await rounds.preload();
      if (rounds.get(detail.turnId)) return;
      const ordinal = turns.get(detail.turnId)?.ordinal;
      await rounds.insert({
        turnId: detail.turnId,
        taskId: detail.taskId,
        workspaceKey: workspaceKey(detail.workspacePath),
        documentPath: detail.documentPath,
        prompt: firstLine(detail.prompt),
        status: "live",
        startedAt: now,
        blobId: detail.blobId,
        workspacePath: detail.workspacePath,
        typedPrompt: detail.typedPrompt,
        ...(ordinal ? { ordinal } : {}),
      }).isPersisted.promise;
      // A turn can end before its start is announced — a dead session
      // settles it inside the send — and that settle found no round to
      // end. The turn row still says how it ended.
      const turn = turns.get(detail.turnId);
      if (turn && isEnded(turn.status)) {
        await api.recordSettled({
          taskId: detail.taskId,
          turnId: detail.turnId,
          status: turn.status,
          at: now,
        });
      }
      await prune(now);
    },
    async recordLeft({ turnId }) {
      await rounds.preload();
      const row = rounds.get(turnId);
      if (!row || row.left) return;
      await rounds.update(turnId, (draft) => {
        draft.left = true;
      }).isPersisted.promise;
    },
    async recordReturned({ turnId }) {
      await rounds.preload();
      if (!rounds.get(turnId)?.left) return;
      await rounds.update(turnId, (draft) => {
        draft.left = undefined;
      }).isPersisted.promise;
    },
    async recordMoved({ moves }) {
      await rounds.preload();
      const moved = new Map(moves.map(({ from, to }) => [from, to]));
      const touched = [...rounds.values()]
        .filter(
          (row) =>
            moved.has(row.documentPath) ||
            row.changes?.some((change) => moved.has(change.documentPath)),
        )
        .map((row) => row.turnId);
      if (touched.length === 0) return;
      await rounds.update(touched, (drafts) => {
        for (const draft of drafts) {
          draft.documentPath = moved.get(draft.documentPath) ?? draft.documentPath;
          if (!draft.changes) continue;
          // Ranges already saved under the new path (an editor still open
          // at the old one saves there) are newer than the moved ones.
          const saved = new Set(draft.changes.map((change) => change.documentPath));
          draft.changes = draft.changes
            .filter((change) => !saved.has(moved.get(change.documentPath) ?? ""))
            .map((change) => ({
              ...change,
              documentPath: moved.get(change.documentPath) ?? change.documentPath,
            }));
        }
      }).isPersisted.promise;
    },
    async recordSettled(detail) {
      await rounds.preload();
      const row = rounds.get(detail.turnId);
      if (!row) return;
      // Snapshotted now: the transcript is in memory only, and a revival
      // replays it away.
      const outcome = deriveRoundOutcome({
        entries: transcript(detail.taskId, detail.turnId),
        error: turns.get(detail.turnId)?.error,
        workspacePath: row.workspacePath ?? "",
      });
      await rounds.update(detail.turnId, (draft) => {
        draft.status = detail.status;
        draft.settledAt = detail.at;
        draft.outcome = outcome;
      }).isPersisted.promise;
    },
    async recordRequeued(detail) {
      await rounds.preload();
      const row = rounds.get(detail.turnId);
      if (!row || row.status === "live") return;
      await rounds.update(detail.turnId, (draft) => {
        draft.status = "live";
        draft.settledAt = undefined;
        draft.outcome = undefined;
      }).isPersisted.promise;
    },
    async settleOrphaned() {
      await rounds.preload();
      await prune(Date.now());
      const orphaned = [...rounds.values()]
        .filter((row) => row.status === "live" && !turns.get(row.turnId))
        .map((row) => row.turnId);
      if (orphaned.length === 0) return;
      const now = Date.now();
      await rounds.update(orphaned, (drafts) => {
        for (const draft of drafts) {
          draft.status = "cancelled";
          draft.settledAt = now;
        }
      }).isPersisted.promise;
    },
    track() {
      void api.settleOrphaned().catch((error) => {
        console.error("Failed to settle orphaned prompt rounds:", error);
      });
      const stops = [
        hooks.on("widget:round-started", (detail) => {
          void api.recordStarted(detail).catch((error) => {
            console.error("Failed to record a prompt round:", error);
          });
        }),
        hooks.on("widget:round-left", (detail) => {
          void api.recordLeft(detail).catch((error) => {
            console.error("Failed to record a widget leaving its round:", error);
          });
        }),
        hooks.on("widget:round-returned", (detail) => {
          void api.recordReturned(detail).catch((error) => {
            console.error("Failed to record a widget coming back to its round:", error);
          });
        }),
        hooks.on("files:moved", (detail) => {
          void api.recordMoved(detail).catch((error) => {
            console.error("Failed to move prompt rounds with their document:", error);
          });
        }),
        hooks.on("agent:turn-requeued", (detail) => {
          void api.recordRequeued(detail).catch((error) => {
            console.error("Failed to reopen a prompt round:", error);
          });
        }),
        hooks.on("agent:turn-settled", (detail) => {
          void api.recordSettled(detail).catch((error) => {
            console.error("Failed to settle a prompt round:", error);
          });
        }),
      ];
      return () => stops.forEach((stop) => stop());
    },
  };
  return api;
}

/** A row as the widget reads it. */
export function storedRoundOf(row: PromptRoundRow): StoredRound {
  return {
    turnId: row.turnId,
    taskId: row.taskId,
    status: row.status,
    prompt: row.typedPrompt ?? row.prompt,
    outcome: row.outcome ?? null,
    ...(row.ordinal ? { ordinal: row.ordinal } : {}),
  };
}

function isEnded(
  status: AgentTurnStatus,
): status is "completed" | "cancelled" | "error" {
  return status === "completed" || status === "cancelled" || status === "error";
}

/**
 * The rows to drop, pure — exported for tests. A settled round older than
 * the retention window goes. Past that, the oldest rows go until the cap
 * holds — except a widget's newest round still inside the window, which is
 * what its done face reads.
 */
export function roundsToEvict(rows: PromptRoundRow[], now: number): string[] {
  // A settled row without a settle time (one settled as orphaned before
  // it recorded one) ages from when it started.
  const expired = (row: PromptRoundRow) =>
    row.status !== "live" &&
    now - (row.settledAt ?? row.startedAt) > PROMPT_ROUND_RETENTION_MS;
  const doomed = new Set(rows.filter(expired).map((row) => row.turnId));
  const kept = rows
    .filter((row) => !doomed.has(row.turnId))
    .sort((a, b) => a.startedAt - b.startedAt);
  const newestByWidget = new Map<string, string>();
  for (const row of kept) {
    if (row.blobId) newestByWidget.set(row.blobId, row.turnId);
  }
  const protectedIds = new Set(newestByWidget.values());
  let excess = kept.length - MAX_PROMPT_ROUNDS;
  for (const row of kept) {
    if (excess <= 0) break;
    if (protectedIds.has(row.turnId)) continue;
    doomed.add(row.turnId);
    excess -= 1;
  }
  return [...doomed];
}

/** Live rounds first, then newest first within each group. */
function byActivity(a: PromptRound, b: PromptRound): number {
  const liveA = isLiveRound(a) ? 1 : 0;
  const liveB = isLiveRound(b) ? 1 : 0;
  if (liveA !== liveB) return liveB - liveA;
  return b.startedAt - a.startedAt;
}

/**
 * The stored rows joined to the open set and to their turn rows, each
 * round standing where its widget says it does (`roundStatus`) — pure,
 * exported for tests.
 *
 * A live row whose turn row is gone reads as cancelled, the same answer
 * `settleOrphaned` writes at boot (MET-208). The turn row is the only
 * thing that can say a round is still moving, and several paths delete one
 * without settling it first — a withdrawn queued prompt, a purged task, a
 * revival replacing its history. Reading the absence as "running" pinned
 * those rounds live in the sidebar until the next launch.
 */
export function derivePromptRounds(
  rows: PromptRoundRow[],
  openWorkspaces: Pick<OpenWorkspaceRow, "key" | "path">[],
  turns: Pick<AgentTurn, "turnId" | "status">[],
): PromptRound[] {
  const pathByKey = new Map(openWorkspaces.map((row) => [row.key, row.path]));
  const turnById = new Map(turns.map((turn) => [turn.turnId, turn]));
  const rounds: PromptRound[] = [];
  for (const row of rows) {
    const workspacePath = pathByKey.get(row.workspaceKey);
    if (workspacePath === undefined) continue;
    // A listed round's turn row, when it has none, is gone for good.
    const status =
      roundStatus(row.status, turnById.get(row.turnId)?.status, true) ??
      "cancelled";
    rounds.push({
      turnId: row.turnId,
      taskId: row.taskId,
      workspacePath,
      documentPath: row.documentPath,
      prompt: row.prompt,
      status,
      startedAt: row.startedAt,
      ...(row.blobId ? { blobId: row.blobId } : {}),
      ...(row.left ? { left: true as const } : {}),
    });
  }
  return rounds.sort(byActivity);
}

declare module "@notefig/core" {
  interface CoreModules {
    promptRounds: PromptRoundsApi;
  }
}

/** Settles orphaned rounds, then follows prompt events. */
export const promptRoundsModule = defineModule({
  name: "promptRounds",
  needs: [platformModule, agentStoreModule],
  register: (ctx) => {
    const store = ctx.use("agentStore");
    return createPromptRounds({
      persistence: ctx.use("platform").db.get(),
      turns: store.turns,
      transcript: (taskId, turnId) =>
        store.entriesForTask(taskId).filter((entry) => entry.turnId === turnId),
      hooks: ctx.hooks,
    });
  },
  boot: (rounds) => rounds.track(),
});
