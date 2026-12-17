/**
 * Seen — when the user last had each target in front of them.
 *
 * What a session or a widget round has to tell (their notification kinds,
 * modules/notifications) is a comparison against it: a turn is news when
 * it settled after the user last looked at where it lives. That leaves this
 * module one fact to keep — "last looked", one persisted timestamp per
 * target — and one global listener to keep it: a tab coming to the front
 * (of a focused window) marks its target seen, and a turn that settles on
 * the target already in front is seen the moment it lands.
 *
 * A target is where a turn's result shows up: the chat tab for a session's
 * own turns, the document for a prompt widget's rounds.
 *
 * The ledger starts somewhere: the first launch that keeps it this way
 * writes its moment as one more row (`SEEN_SINCE`), and a target with no
 * row of its own was seen then. Results from before, which an earlier
 * version let a relaunch clear without recording a look, stay history
 * instead of all needing the user at once (MET-309).
 */
import { createCollection } from "@tanstack/react-db";
import {
  persistedCollectionOptions,
  type PersistedCollectionPersistence,
} from "@tanstack/db-sqlite-persistence-core";
import type { PromptRoundsCollection } from "@/modules/prompt-rounds";
import { agentTaskIdFromTabId, isFileTabId } from "@/modules/tabs";
import { defineModule, type CoreHookMap, type Hooks } from "@notefig/core";
import { promptRoundsModule } from "@/modules/prompt-rounds";
import { platformModule } from "@/core/services";

export const SEEN_COLLECTION_ID = "seen";

export type SeenTarget =
  { kind: "task"; id: string } | { kind: "document"; id: string };

export interface SeenRow {
  /** `seenKey(target)` */
  id: string;
  lastSeenAt: number;
}

/** The ledger's starting point's row; no target's key has this shape. */
const SEEN_SINCE = "since";

export function seenKey(target: SeenTarget): string {
  return `${target.kind}:${target.id}`;
}

/** What a tab is, as a target: the task for a chat tab, the document for a
 *  file tab, nothing for the rest. */
export function targetOfTab(tabId: string | null): SeenTarget | null {
  if (tabId === null) return null;
  const taskId = agentTaskIdFromTabId(tabId);
  if (taskId !== null) return { kind: "task", id: taskId };
  return isFileTabId(tabId) ? { kind: "document", id: tabId } : null;
}

/** `core.seen`: the ledger and what keeps it. */
export interface SeenApi {
  readonly collection: ReturnType<typeof createSeenCollection>;
  /** Where a settled turn shows up: its widget's document when it was a
   *  widget round, else the session's chat tab. */
  targetOfSettledTurn(
    detail: Pick<CoreHookMap["agent:turn-settled"], "taskId" | "turnId">,
  ): SeenTarget;
  markSeen(target: SeenTarget, at?: number): Promise<void>;
  /** Loaded, with its starting point written: what reads it waits on this. */
  ready(): Promise<void>;
  /** The tab in front. Its target is seen now — if the window is focused;
   *  otherwise when the user comes back to it. */
  setActiveTab(tabId: string | null): void;
  /** The listener's body: a turn settling on the target in front has been
   *  seen — it landed under the user's eyes. Seen at the turn's own settle
   *  time, the value its rows store, so the comparison cannot be split by
   *  two clocks. A backgrounded window has nothing in front, so a turn
   *  settling there needs attention. */
  recordSettledTurn(detail: CoreHookMap["agent:turn-settled"]): Promise<void>;
  /** Documents moved: what was seen of each is the new path's — a moved
   *  document has nothing new in it for being moved. */
  recordMoved(detail: CoreHookMap["files:moved"]): Promise<void>;
  /** Boot: the global listeners, plus the window's focus. Returns the
   *  unsubscribe. */
  track(): () => void;
}

function createSeenCollection(persistence: PersistedCollectionPersistence) {
  return createCollection(
    persistedCollectionOptions<SeenRow, string>({
      id: SEEN_COLLECTION_ID,
      getKey: (row) => row.id,
      persistence,
    }),
  );
}

export function createSeen({
  persistence,
  rounds,
  hooks,
}: {
  persistence: PersistedCollectionPersistence;
  rounds: Pick<PromptRoundsCollection, "get">;
  /** Where settled turns are announced. */
  hooks: Pick<Hooks, "on">;
}): SeenApi {
  const seen = createSeenCollection(persistence);

  // In front means under the user's eyes: the active tab of a focused
  // window. Both halves are updated synchronously by the events that change
  // them — a blur flips `windowFocused` before any turn that settles after
  // it can be read against it (no React render in between).
  let activeTarget: SeenTarget | null = null;
  let windowFocused = true;

  let loaded: Promise<void> | null = null;

  const inFrontKey = () =>
    windowFocused && activeTarget ? seenKey(activeTarget) : null;

  const api: SeenApi = {
    collection: seen,
    targetOfSettledTurn(detail) {
      const round = rounds.get(detail.turnId);
      return round
        ? { kind: "document", id: round.documentPath }
        : { kind: "task", id: detail.taskId };
    },
    async markSeen(target, at = Date.now()) {
      // Loaded, it writes now: a turn that settles in front is seen in the
      // same tick its row changes, before anything reads it as news.
      if (!seen.isReady()) await seen.preload();
      const id = seenKey(target);
      const write = seen.get(id)
        ? seen.update(id, (draft) => {
            draft.lastSeenAt = Math.max(draft.lastSeenAt, at);
          })
        : seen.insert({ id, lastSeenAt: at });
      await write.isPersisted.promise;
    },
    ready() {
      return (loaded ??= (async () => {
        await seen.preload();
        if (seen.has(SEEN_SINCE)) return;
        // Read from the collection as soon as it's in; not waiting for the
        // write keeps startup off the database while it's busiest (waiting
        // here held up dictation's mic in e2e). A launch that loses the
        // write starts the ledger again on the next.
        seen.insert({ id: SEEN_SINCE, lastSeenAt: Date.now() });
      })());
    },
    setActiveTab(tabId) {
      activeTarget = targetOfTab(tabId);
      if (windowFocused && activeTarget) void api.markSeen(activeTarget);
    },
    async recordSettledTurn(detail) {
      const target = api.targetOfSettledTurn(detail);
      if (seenKey(target) === inFrontKey()) {
        await api.markSeen(target, detail.at);
      }
    },
    async recordMoved({ moves }) {
      if (!seen.isReady()) await seen.preload();
      const rows = moves.flatMap(({ from, to }) => {
        const row = seen.get(seenKey({ kind: "document", id: from }));
        return row ? [{ row, to: seenKey({ kind: "document", id: to }) }] : [];
      });
      if (rows.length === 0) return;
      const writes = rows.map(({ row, to }) => {
        const held = seen.get(to);
        return held
          ? seen.update(to, (draft) => {
              draft.lastSeenAt = Math.max(draft.lastSeenAt, row.lastSeenAt);
            })
          : seen.insert({ id: to, lastSeenAt: row.lastSeenAt });
      });
      writes.push(seen.delete(rows.map(({ row }) => row.id)));
      await Promise.all(writes.map((write) => write.isPersisted.promise));
    },
    track() {
      const onFocus = () => {
        windowFocused = true;
        // Coming back is looking again: the tab in front is seen now.
        if (activeTarget) void api.markSeen(activeTarget);
      };
      const onBlur = () => {
        windowFocused = false;
      };
      window.addEventListener("focus", onFocus);
      window.addEventListener("blur", onBlur);
      const stopSettled = hooks.on("agent:turn-settled", (detail) => {
        void api.recordSettledTurn(detail).catch((error) => {
          console.error("Failed to mark a settled turn seen:", error);
        });
      });
      const stopMoved = hooks.on("files:moved", (detail) => {
        void api.recordMoved(detail).catch((error) => {
          console.error("Failed to move what was seen of a document:", error);
        });
      });
      return () => {
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("blur", onBlur);
        windowFocused = true;
        stopSettled();
        stopMoved();
      };
    },
  };
  return api;
}

export function lastSeenAt(
  seen: ReadonlyMap<string, number>,
  target: SeenTarget,
): number {
  // A look from before the ledger started is no later than its start:
  // what settled between the two is history too.
  return Math.max(seen.get(seenKey(target)) ?? 0, seenSince(seen));
}

/** When the ledger started: what settled before then was seen. */
export function seenSince(seen: ReadonlyMap<string, number>): number {
  return seen.get(SEEN_SINCE) ?? 0;
}

declare module "@notefig/core" {
  interface CoreModules {
    seen: SeenApi;
  }
}

/** Window focus and settled turns feed the seen ledger. */
export const seenModule = defineModule({
  name: "seen",
  needs: [platformModule, promptRoundsModule],
  register: (ctx) =>
    createSeen({
      persistence: ctx.use("platform").db.get(),
      rounds: ctx.use("promptRounds").collection,
      hooks: ctx.hooks,
    }),
  boot: (seen) => {
    seen.ready().catch((error) => console.error("Failed to start the seen ledger:", error));
    return seen.track();
  },
});
