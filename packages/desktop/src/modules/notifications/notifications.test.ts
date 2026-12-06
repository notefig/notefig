import { describe, expect, it, vi } from "vitest";
import { createCollection, localOnlyCollectionOptions } from "@tanstack/react-db";
import { createHooks } from "@notefig/core";
import {
  createNotifications,
  type NotificationDraft,
  type NotificationKind,
} from "@/modules/notifications";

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

/** Notifications over fresh hooks, and what they announce. */
function setup() {
  const hooks = createHooks();
  const announce = vi.fn();
  hooks.on("notifications:arrived", announce);
  return { notifications: createNotifications({ hooks }), announce };
}

/** Change notifications land after a microtask; reconciles after another. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("notifications", () => {
  it("keeps what a kind says: arrivals, changes and departures follow its facts", async () => {
    const facts = factsCollection();
    facts.insert({ id: "a", at: 1 });
    const { notifications, announce } = setup();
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
    // An arrival, and one that is news again, with what each says.
    expect(announce.mock.calls.map(([{ row, text }]) => [row.id, text.title]).sort()).toEqual([
      ["agent:session:a", "a"],
      ["agent:session:b", "b"],
    ]);

    facts.delete("b");
    await settle();
    expect(notifications.collection.has("agent:session:b")).toBe(false);
  });

  it("reconciles nothing until what the kind reads has loaded", async () => {
    const facts = factsCollection();
    let load!: () => void;
    const { notifications, announce } = setup();
    notifications.register(factKind(facts, new Promise<void>((resolve) => (load = resolve))));
    facts.insert({ id: "a", at: 1 });
    await settle();
    expect(notifications.collection.toArray).toEqual([]);
    load();
    await settle();
    expect(notifications.collection.has("agent:session:a")).toBe(true);
    // What was there once it loaded was there already: not news.
    expect(announce).not.toHaveBeenCalled();
  });
});
