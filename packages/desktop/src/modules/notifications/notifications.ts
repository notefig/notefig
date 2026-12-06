/**
 * Notifications — what the app has to tell the user, from every module
 * that has something to tell, kept in one place.
 *
 * A module with something to tell registers a kind: what it has to say
 * right now (`current`), derived from facts it already keeps, and which of
 * its collections can change that (`watch`). A change in one of them
 * revalidates the kind: what it says now is reconciled into this module's
 * rows — new ones arrive, changed ones update, the ones it no longer says
 * leave. A kind never adds or removes a notification itself, so none can
 * be missed or outlive its fact.
 *
 * What belongs to the user, not to a kind, is kept here: that a
 * notification was hidden (×) until something newer arrives under it —
 * even while it is away (its project closed) — and that it already
 * arrived, across a relaunch too, so a relaunch announces nothing. An
 * arrival is announced outside the window (`announce`).
 *
 * Each kind adds its id and its rows' detail to `NotificationDetails`;
 * every kind needs a view (components/notifications).
 */
import { createCollection } from "@tanstack/react-db";
import {
  persistedCollectionOptions,
  type PersistedCollectionPersistence,
} from "@tanstack/db-sqlite-persistence-core";
import { defineModule } from "@notefig/core";
import { platformModule } from "@/core/services";

export const NOTIFICATIONS_COLLECTION_ID = "notifications";
const HIDDEN_AWAY_COLLECTION_ID = "notifications-hidden-away";

/** Kind id → what its rows carry. Each kind's module adds its own. */
export interface NotificationDetails {}
export type NotificationKindId = keyof NotificationDetails;

/** An ask blocks work until answered; an error and news wait to be seen. */
export type NotificationUrgency = "ask" | "error" | "news";

/** A notification as its kind says it. */
export interface NotificationDraft<K extends NotificationKindId = NotificationKindId> {
  /** The kind's own id for what it is about: one notification per key. */
  key: string;
  /** When it became news. A later one is news again: it comes back if hidden. */
  at: number;
  urgency: NotificationUrgency;
  /** The tab it already shows in, if any: while that tab is in front, the
   *  notification would only repeat it. */
  place?: string;
  detail: NotificationDetails[K];
}

export type NotificationRow = {
  [K in NotificationKindId]: NotificationDraft<K> & {
    /** `${kind}:${key}` */
    id: string;
    kind: K;
    /** When the user hid it; it shows again once `at` is later. */
    hiddenAt?: number;
  };
}[NotificationKindId];

/** What an arrival says outside the window: plain text. */
export interface NotificationText {
  title: string;
  body?: string;
}

export interface NotificationKind<K extends NotificationKindId> {
  id: K;
  /** The collections whose changes can change what it says. */
  watch: readonly { subscribeChanges(callback: () => void): { unsubscribe(): void } }[];
  /** Resolves once what `current` reads has loaded: before that, an empty
   *  answer would read as everything having left. */
  ready(): Promise<unknown>;
  current(): NotificationDraft<K>[];
  describe(draft: NotificationDraft<K>): NotificationText;
}

/** `core.notifications` */
export interface NotificationsApi {
  readonly collection: ReturnType<typeof createNotificationsCollection>;
  /** Keep a kind's notifications from now on; returns the stop. */
  register<K extends NotificationKindId>(kind: NotificationKind<K>): () => void;
  /** Out of the notification until something newer arrives under it. It
   *  is still listed where everything is (Everything's Needs you). */
  hide(id: string): void;
}

function createNotificationsCollection(persistence: PersistedCollectionPersistence) {
  return createCollection(
    persistedCollectionOptions<NotificationRow, string>({
      id: NOTIFICATIONS_COLLECTION_ID,
      getKey: (row) => row.id,
      persistence,
    }),
  );
}

/** When the user hid a notification that has since left (its project
 *  closed): if it comes back no newer, it comes back hidden. Only this
 *  module reads it; an entry leaves when its notification returns. */
function createHiddenAwayCollection(persistence: PersistedCollectionPersistence) {
  return createCollection(
    persistedCollectionOptions<{ id: string; hiddenAt: number }, string>({
      id: HIDDEN_AWAY_COLLECTION_ID,
      getKey: (row) => row.id,
      persistence,
    }),
  );
}

const changed = (row: NotificationRow, draft: NotificationDraft) =>
  row.at !== draft.at ||
  row.urgency !== draft.urgency ||
  row.place !== draft.place ||
  JSON.stringify(row.detail) !== JSON.stringify(draft.detail);

export function createNotifications({
  persistence,
  announce,
}: {
  persistence: PersistedCollectionPersistence;
  /** Tell the user outside the window that something arrived. */
  announce: (text: NotificationText) => void;
}): NotificationsApi {
  const collection = createNotificationsCollection(persistence);
  const hiddenAway = createHiddenAwayCollection(persistence);

  /** What `kind` says now, made this module's rows. Arrivals are
   *  announced unless `quiet` (the first pass: what was there already). */
  function reconcile<K extends NotificationKindId>(kind: NotificationKind<K>, quiet: boolean) {
    const drafts = new Map(kind.current().map((draft) => [`${kind.id}:${draft.key}`, draft]));
    const rows = collection.toArray.filter((row) => row.kind === kind.id);
    const gone = rows.filter((row) => !drafts.has(row.id));
    const arrived = [...drafts].filter(([id]) => !collection.has(id));
    const moved = rows.filter((row) => drafts.has(row.id) && changed(row, drafts.get(row.id)!));
    const leaving = gone.flatMap(({ id, hiddenAt }) => (hiddenAt ? [{ id, hiddenAt }] : []));
    const returning = arrived.flatMap(([id]) => (hiddenAway.has(id) ? [id] : []));
    // One write each, not one per row (per-row writes in a loop are quadratic).
    if (leaving.length > 0) hiddenAway.insert(leaving);
    if (gone.length > 0) collection.delete(gone.map((row) => row.id));
    if (arrived.length > 0) {
      collection.insert(
        arrived.map(
          ([id, draft]) =>
            ({ ...draft, id, kind: kind.id, hiddenAt: hiddenAway.get(id)?.hiddenAt }) as NotificationRow,
        ),
      );
    }
    if (returning.length > 0) hiddenAway.delete(returning);
    if (moved.length > 0) {
      collection.update(
        moved.map((row) => row.id),
        (rows) => {
          for (const row of rows) Object.assign(row, drafts.get(row.id));
        },
      );
    }
    if (quiet) return;
    const newer = moved.filter((row) => drafts.get(row.id)!.at > row.at).map((row) => row.id);
    for (const id of [...arrived.map(([id]) => id), ...newer]) {
      announce(kind.describe(drafts.get(id)!));
    }
  }

  return {
    collection,
    register(kind) {
      let live = true;
      let ready = false;
      let queued = false;
      // Changes land in bursts (a turn settling writes several rows): one
      // revalidation for the lot, after them.
      const revalidate = () => {
        if (!ready || queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (live) reconcile(kind, false);
        });
      };
      const subscriptions = kind.watch.map((source) => source.subscribeChanges(revalidate));
      // Never written before both have loaded: a write before hydration is
      // lost on the next launch (modules/kv's `upsert`).
      void Promise.all([collection.preload(), hiddenAway.preload(), kind.ready()]).then(() => {
        if (!live) return;
        ready = true;
        reconcile(kind, true);
      });
      return () => {
        live = false;
        for (const subscription of subscriptions) subscription.unsubscribe();
      };
    },
    hide(id) {
      if (!collection.has(id)) return;
      collection.update(id, (row) => {
        row.hiddenAt = Date.now();
      });
    },
  };
}

/** Whether a notification shows: not hidden, or newer than when it was. */
export function isShown(row: Pick<NotificationRow, "at" | "hiddenAt">): boolean {
  return row.hiddenAt === undefined || row.at > row.hiddenAt;
}

declare module "@notefig/core" {
  interface CoreModules {
    notifications: NotificationsApi;
  }
}

export const notificationsModule = defineModule({
  name: "notifications",
  needs: [platformModule],
  register: (ctx) => {
    const platform = ctx.use("platform");
    return createNotifications({
      persistence: platform.db.get(),
      announce: (text) => platform.ui.notify?.(text),
    });
  },
});
