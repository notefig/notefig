import { describe, expect, it, vi } from "vitest";
import { createCollection, localOnlyCollectionOptions } from "@tanstack/react-db";
import {
  createNotifications,
  isShown,
  type NotificationDraft,
  type NotificationKind,
} from "@/modules/notifications";
import { createNodeTestDb } from "@/testing/node-db";

type Fact = { id: string; at: number };

/** A kind over a collection of facts: one news notification per fact.
 *  (Under a real kind's id: the module doesn't care which.) */
function factKind(facts: ReturnType<typeof factsCollection>, ready = Promise.resolve()) {
  const kind: NotificationKind<"agent:session"> = {
    id: "agent:session",
    watch: [facts],
    ready: () => ready,
    current: () =>
      facts.toArray.map(
        (fact): NotificationDraft<"agent:session"> => ({
          key: fact.id,
          at: fact.at,
          urgency: "news",
          detail: { taskId: fact.id, turnId: null, workspaceKey: "/ws" },
        }),
      ),
    describe: ({ key }) => ({ title: key }),
  };
  return kind;
}

const factsCollection = () =>
  createCollection(localOnlyCollectionOptions<Fact, string>({ getKey: (fact) => fact.id }));

/** Change notifications land after a microtask; reconciles after another. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("notifications", () => {
  it("keeps what a kind says: arrivals, changes and departures follow its facts", async () => {
    const facts = factsCollection();
    facts.insert({ id: "a", at: 1 });
    const announce = vi.fn();
    const notifications = createNotifications({ persistence: createNodeTestDb().get(), announce });
    notifications.register(factKind(facts));
    await settle();
    expect(notifications.collection.toArray.map((row) => row.id)).toEqual(["agent:session:a"]);
    // What was there when it started is not announced.
    expect(announce).not.toHaveBeenCalled();

    facts.insert({ id: "b", at: 2 });
    facts.update("a", (fact) => {
      fact.at = 3;
    });
    await settle();
    expect(notifications.collection.get("agent:session:a")?.at).toBe(3);
    expect(announce.mock.calls.map(([text]) => text.title).sort()).toEqual(["a", "b"]);

    facts.delete("b");
    await settle();
    expect(notifications.collection.has("agent:session:b")).toBe(false);
  });

  it("reconciles nothing until what the kind reads has loaded", async () => {
    const facts = factsCollection();
    let load!: () => void;
    const notifications = createNotifications({
      persistence: createNodeTestDb().get(),
      announce: () => {},
    });
    notifications.register(factKind(facts, new Promise<void>((resolve) => (load = resolve))));
    facts.insert({ id: "a", at: 1 });
    await settle();
    expect(notifications.collection.toArray).toEqual([]);
    load();
    await settle();
    expect(notifications.collection.has("agent:session:a")).toBe(true);
  });

  it("a hidden notification shows again when something newer arrives under it, and stays hidden across a relaunch", async () => {
    const db = createNodeTestDb();
    const facts = factsCollection();
    facts.insert({ id: "a", at: 1 });
    const first = createNotifications({ persistence: db.get(), announce: () => {} });
    const stop = first.register(factKind(facts));
    await settle();
    first.hide("agent:session:a");
    const hidden = first.collection.get("agent:session:a")!;
    expect(isShown(hidden)).toBe(false);
    stop();

    // Relaunch: the row comes back hidden, and is not announced again.
    const announce = vi.fn();
    const second = createNotifications({ persistence: db.get(), announce });
    second.register(factKind(facts));
    await settle();
    await settle();
    expect(isShown(second.collection.get("agent:session:a")!)).toBe(false);
    expect(announce).not.toHaveBeenCalled();

    facts.update("a", (fact) => {
      fact.at = Date.now() + 1_000;
    });
    await settle();
    expect(isShown(second.collection.get("agent:session:a")!)).toBe(true);
  });

  it("a hidden notification that leaves for a while (its project closed) comes back hidden", async () => {
    const facts = factsCollection();
    facts.insert({ id: "a", at: 1 });
    const notifications = createNotifications({
      persistence: createNodeTestDb().get(),
      announce: () => {},
    });
    notifications.register(factKind(facts));
    await settle();
    notifications.hide("agent:session:a");

    facts.delete("a");
    await settle();
    expect(notifications.collection.has("agent:session:a")).toBe(false);
    facts.insert({ id: "a", at: 1 });
    await settle();
    expect(isShown(notifications.collection.get("agent:session:a")!)).toBe(false);
  });
});
