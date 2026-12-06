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
 * An arrival — or one that is news again (a later `at`) — is announced
 * on core's hooks (`notifications:arrived`): the window shows it as a
 * toast (components/notifications), and it is passed on outside the window
 * (`platform.ui.notify`). What is already there when a kind starts is not
 * news, so a relaunch announces nothing. The rows are what is true now,
 * rebuilt from the kinds' facts each launch: nothing here is stored.
 *
 * Each kind adds its id and its rows' detail to `NotificationDetails`;
 * every kind needs a view (components/notifications).
 */
import { createCollection, localOnlyCollectionOptions } from "@tanstack/react-db";
import { defineModule, type Hooks } from "@notefig/core";
import { platformModule } from "@/core/services";

/** Kind id → what its rows carry. Each kind's module adds its own. */
export interface NotificationDetails {}
export type NotificationKindId = keyof NotificationDetails;

/** An ask blocks work until answered; an error and news wait to be seen. */
export type NotificationUrgency = "ask" | "error" | "news";

/** A notification as its kind says it. */
export interface NotificationDraft<K extends NotificationKindId = NotificationKindId> {
  /** The kind's own id for what it is about: one notification per key. */
  key: string;
  /** When it became news. A later one is news again: announced anew. */
  at: number;
  urgency: NotificationUrgency;
  /** The id of the tab it already shows in, if any (a session's chat tab,
   *  or a document's, whose id is its path): while that tab is in front,
   *  the notification would only repeat it. */
  place?: string;
  detail: NotificationDetails[K];
}

export type NotificationRow = {
  [K in NotificationKindId]: NotificationDraft<K> & {
    /** `${kind}:${key}` */
    id: string;
    kind: K;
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
}

function createNotificationsCollection() {
  return createCollection(
    localOnlyCollectionOptions<NotificationRow, string>({ getKey: (row) => row.id }),
  );
}

const changed = (row: NotificationRow, draft: NotificationDraft) =>
  row.at !== draft.at ||
  row.urgency !== draft.urgency ||
  row.place !== draft.place ||
  JSON.stringify(row.detail) !== JSON.stringify(draft.detail);

export function createNotifications({ hooks }: { hooks: Hooks }): NotificationsApi {
  const collection = createNotificationsCollection();

  /** What `kind` says now, made this module's rows. Arrivals are
   *  announced unless `quiet` (the first pass: what was there already). */
  function reconcile<K extends NotificationKindId>(kind: NotificationKind<K>, quiet: boolean) {
    const drafts = new Map(kind.current().map((draft) => [`${kind.id}:${draft.key}`, draft]));
    const rows = collection.toArray.filter((row) => row.kind === kind.id);
    const gone = rows.filter((row) => !drafts.has(row.id)).map((row) => row.id);
    const arrived = [...drafts].filter(([id]) => !collection.has(id));
    const moved = rows.filter((row) => drafts.has(row.id) && changed(row, drafts.get(row.id)!));
    // One write each, not one per row (per-row writes in a loop are quadratic).
    if (gone.length > 0) collection.delete(gone);
    if (arrived.length > 0) {
      collection.insert(
        arrived.map(([id, draft]) => ({ ...draft, id, kind: kind.id }) as NotificationRow),
      );
    }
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
      hooks.emit("notifications:arrived", {
        row: collection.get(id)!,
        text: kind.describe(drafts.get(id)!),
      });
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
      // Before what it reads has loaded, everything would look new.
      void kind.ready().then(() => {
        if (!live) return;
        ready = true;
        reconcile(kind, true);
      });
      return () => {
        live = false;
        for (const subscription of subscriptions) subscription.unsubscribe();
      };
    },
  };
}

declare module "@notefig/core" {
  interface CoreModules {
    notifications: NotificationsApi;
  }
  interface CoreHookMap {
    /** A notification arrived, or is news again: `text` is what it says
     *  outside the window. */
    "notifications:arrived": { row: NotificationRow; text: NotificationText };
  }
}

export const notificationsModule = defineModule({
  name: "notifications",
  needs: [platformModule],
  register: (ctx) => createNotifications({ hooks: ctx.hooks }),
  // Outside the window, too, where the platform can say it.
  boot: (_, ctx) => {
    const { ui } = ctx.use("platform");
    return ctx.hooks.on("notifications:arrived", ({ text }) => ui.notify?.(text));
  },
});
