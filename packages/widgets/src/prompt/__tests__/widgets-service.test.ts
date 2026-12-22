import { describe, expect, it, vi } from "vitest";
import {
  dispatched,
  testPrompts,
  testReviewRanges,
} from "../../testing/test-prompts";
import { capabilitiesOf } from "../machine";
import { draftClosed, roundStatus } from "../widgets-service";

const ROUND = { taskId: "task_1", turnId: "trn_1" };

describe("createPromptWidgets", () => {
  it("walks a round from send to settled, following the agent's rows", async () => {
    const t = testPrompts();
    const seen: string[] = [];
    t.prompts.subscribe("blob", () => seen.push(t.prompts.get("blob").state.name));

    expect(await t.send("blob", "summarize", ROUND)).toBe(true);
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "working", turn: "queued" },
      boundTaskId: "task_1",
      boundTurnId: "trn_1",
      lastSentPrompt: "summarize",
    });
    expect(seen[0]).toBe("sending");

    t.setTurn("trn_1", "task_1", "running");
    expect(t.prompts.get("blob").state).toEqual({ name: "working", turn: "running" });
    t.setPendingPermission("task_1", true);
    expect(t.prompts.get("blob").state).toEqual({
      name: "asking",
      ask: { kind: "permission" },
    });
    t.setPendingPermission("task_1", false);
    t.setTurn("trn_1", "task_1", "completed");
    expect(t.prompts.get("blob").state).toEqual({ name: "settled", outcome: "done" });
  });

  it("treats a turn row that hasn't appeared yet as queued, and a vanished one as cancelled", async () => {
    // The round is over, as its list of rounds says too — but the session
    // stays: a revived session replays its turns away, and the widget
    // still belongs to it.
    const t = testPrompts();
    await t.prompts.send("blob", "hi", async () => dispatched(ROUND, "hi"));
    expect(t.prompts.get("blob").state).toEqual({ name: "working", turn: "queued" });
    t.setTurn("trn_1", "task_1", "running");
    t.removeTurn("trn_1");
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "settled", outcome: "cancelled" },
      boundTaskId: "task_1",
      boundTurnId: "trn_1",
      lastSentPrompt: "hi",
    });
  });

  it("returns to composing when the dispatch fails", async () => {
    const t = testPrompts();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await t.prompts.send("blob", "hi", async () => {
        throw new Error("no session");
      }),
    ).toBe(false);
    expect(t.prompts.get("blob").state.name).toBe("composing");
    error.mockRestore();
  });

  it("won't send while a round is live", async () => {
    const t = testPrompts();
    await t.send("blob", "first", ROUND);
    const dispatch = vi.fn(async () =>
      dispatched({ taskId: "task_1", turnId: "trn_2" }),
    );
    expect(await t.prompts.send("blob", "second", dispatch)).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("withdraws a queued turn and cancels a running one", async () => {
    const t = testPrompts();
    await t.send("blob", "hi", ROUND);
    expect(t.prompts.stop("blob", t.commands)).toBe("withdrawn");
    expect(t.commands.removeQueuedPrompt).toHaveBeenCalledWith("task_1", "trn_1");
    expect(t.prompts.get("blob").boundTurnId).toBeNull();

    await t.send("blob", "again", { taskId: "task_1", turnId: "trn_2" });
    t.setTurn("trn_2", "task_1", "running");
    expect(t.prompts.stop("blob", t.commands)).toBe("cancelled");
    expect(t.commands.cancelTask).toHaveBeenCalledWith("task_1");
    expect(t.prompts.get("blob").boundTurnId).toBe("trn_2");
    expect(t.prompts.stop("other", t.commands)).toBe("none");
  });

  it("restores a persisted session without clobbering a live one", async () => {
    const t = testPrompts();
    t.prompts.restore("blob_restored", "task_7");
    expect(t.prompts.get("blob_restored")).toMatchObject({
      state: { name: "composing" },
      boundTaskId: "task_7",
      boundTurnId: null,
    });

    await t.send("blob_live", "hi", ROUND);
    t.prompts.restore("blob_live", "task_other");
    expect(t.prompts.get("blob_live").boundTaskId).toBe("task_1");
  });

  it("finds the widget for a task, preferring the one watching a turn", async () => {
    const t = testPrompts();
    await t.send("blob_a", "a", { taskId: "task_x", turnId: "trn_a" });
    expect(t.prompts.findByTask("task_x")).toBeNull();
    t.prompts.setDocument("blob_a", "/ws/a.md");
    await t.send("blob_b", "b", { taskId: "task_x", turnId: "trn_b" });
    t.prompts.setDocument("blob_b", "/ws/b.md");
    expect(t.prompts.findByTask("task_x", "trn_b")).toEqual({
      blobId: "blob_b",
      documentPath: "/ws/b.md",
      boundTurnId: "trn_b",
    });
    expect(t.prompts.findByTask("task_x", "trn_none")).toBeNull();
    expect(t.prompts.findByTask("task_x")?.blobId).toBe("blob_a");
    expect(t.prompts.findByTask("task_other")).toBeNull();
  });

  it("is silent when nothing changed, and keeps a stable snapshot", () => {
    const t = testPrompts();
    const listener = vi.fn();
    t.prompts.subscribe("blob", listener);
    t.prompts.setDocument("blob", "/ws/e.md");
    t.prompts.setDocument("blob", "/ws/e.md");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(t.prompts.get("blob")).toBe(t.prompts.get("blob"));
  });

  it("withdraws a queued turn waiting behind a sign-in instead of cancelling the session", async () => {
    const t = testPrompts();
    await t.send("blob", "hi", ROUND);
    t.setAuthRequired("task_1", true);
    expect(t.prompts.get("blob").state).toEqual({
      name: "asking",
      ask: { kind: "auth" },
    });
    expect(t.prompts.stop("blob", t.commands)).toBe("withdrawn");
    expect(t.commands.removeQueuedPrompt).toHaveBeenCalledWith("task_1", "trn_1");
    expect(t.commands.cancelTask).not.toHaveBeenCalled();
    expect(t.prompts.withdraw("blob", t.commands)).toBe(false);
  });

  it("Escape belongs to the newest stoppable turn among mounted widgets", async () => {
    const t = testPrompts();
    const releases: Record<string, () => void> = {};
    for (const [blobId, turnId, doc] of [
      ["blob_old", "trn_1", "/ws/a.md"],
      ["blob_new", "trn_2", "/ws/a.md"],
      // Another document open in a split pane: one owner across both.
      ["blob_other_pane", "trn_3", "/ws/b.md"],
    ] as const) {
      t.prompts.setDocument(blobId, doc);
      releases[blobId] = t.prompts.claimEscape(blobId);
      await t.send(blobId, "hi", { taskId: "task_1", turnId });
    }
    expect(t.prompts.isNewestStoppable("blob_other_pane")).toBe(true);
    expect(t.prompts.isNewestStoppable("blob_new")).toBe(false);
    expect(t.prompts.isNewestStoppable("blob_old")).toBe(false);
    // Its tab unmounted: it no longer takes the key.
    releases.blob_other_pane();
    expect(t.prompts.isNewestStoppable("blob_other_pane")).toBe(false);
    expect(t.prompts.isNewestStoppable("blob_new")).toBe(true);
    t.prompts.unbind("blob_new");
    expect(t.prompts.isNewestStoppable("blob_old")).toBe(true);
  });

  it("keeps a session's changes when its widget sends a follow-up", async () => {
    const t = testPrompts();
    await t.send("blob_r", "one", { taskId: "task_1", turnId: "trn_1" });
    t.setTurn("trn_1", "task_1", "completed");
    const changes = [
      { taskId: "task_1", turnId: "trn_1", from: 1, to: 3 },
      { taskId: "task_9", turnId: "trn_9", from: 4, to: 5 },
    ];
    t.prompts.review.set("/ws/r.md", changes);
    t.prompts.setDocument("blob_r", "/ws/r.md");
    await t.send("blob_r", "two", { taskId: "task_1", turnId: "trn_2" });
    expect(t.prompts.review.changes("/ws/r.md")).toBe(changes);
  });
});

describe("stored rounds (MET-251)", () => {
  const OUTCOME = {
    response: null,
    summary: "Shortened it.",
    error: null,
    touchedFiles: ["/ws/doc.md"],
  };
  const settled = (turnId = "trn_1", taskId = "task_1") => ({
    turnId,
    taskId,
    status: "completed" as const,
    prompt: "make it shorter\nplease",
    outcome: OUTCOME,
  });

  it("knows its round's place among the session's prompts, from the turn row or its record", async () => {
    const t = testPrompts();
    await t.send("blob", "summarize", ROUND);
    expect(t.prompts.get("blob").ordinal).toBeNull();
    t.setTurn("trn_1", "task_1", "running", { ordinal: 3 });
    expect(t.prompts.get("blob").ordinal).toBe(3);

    // After a relaunch the turn row is gone: the record still knows.
    const restored = testPrompts();
    restored.storeRound("blob", { ...settled(), ordinal: 4 });
    restored.prompts.restore("blob", "task_1");
    expect(restored.prompts.get("blob").ordinal).toBe(4);
    // Moving off the round forgets it.
    restored.prompts.unbind("blob");
    expect(restored.prompts.get("blob").ordinal).toBeNull();
  });

  it("a restored widget comes back as it was left", () => {
    const t = testPrompts();
    t.storeRound("blob", settled());
    t.prompts.restore("blob", "task_1");
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "settled", outcome: "done" },
      boundTaskId: "task_1",
      boundTurnId: "trn_1",
      lastSentPrompt: "make it shorter\nplease",
      outcome: OUTCOME,
    });
  });

  it("adopts a stored round that loads after the restore", () => {
    const t = testPrompts();
    t.prompts.restore("blob", "task_1");
    expect(t.prompts.get("blob").state.name).toBe("composing");
    t.storeRound("blob", settled());
    expect(t.prompts.get("blob").state).toEqual({ name: "settled", outcome: "done" });
  });

  it("a restored round the last run never finished settles when its record does", () => {
    const t = testPrompts();
    t.storeRound("blob", { ...settled(), status: "live", outcome: null });
    t.prompts.restore("blob", "task_1");
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "composing" },
      boundTurnId: "trn_1",
    });
    t.storeRound("blob", { ...settled(), status: "cancelled", outcome: null });
    expect(t.prompts.get("blob").state).toEqual({
      name: "settled",
      outcome: "cancelled",
    });
  });

  it("doesn't adopt another session's round, or once the user moved on", () => {
    const t = testPrompts();
    t.storeRound("other", settled("trn_2", "task_other"));
    t.prompts.restore("other", "task_1");
    t.prompts.restore("moved", "task_1");
    t.prompts.rebind("moved", "task_1");
    t.storeRound("moved", settled());
    for (const blobId of ["other", "moved"]) {
      expect(t.prompts.get(blobId)).toMatchObject({
        state: { name: "composing" },
        boundTurnId: null,
        outcome: null,
      });
    }
  });

  it("stays settled when a session revival replays its turn away", async () => {
    const t = testPrompts();
    await t.send("blob", "make it shorter", ROUND);
    t.setTurn("trn_1", "task_1", "completed");
    t.storeRound("blob", settled());
    expect(t.prompts.get("blob").outcome).toEqual(OUTCOME);
    t.removeTurn("trn_1");
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "settled", outcome: "done" },
      boundTurnId: "trn_1",
      outcome: OUTCOME,
    });
  });

  it("a live round ends when its record does, never before what it left is written", async () => {
    const t = testPrompts();
    await t.send("blob", "make it shorter", ROUND);
    t.storeRound("blob", { ...settled(), status: "live", outcome: null });
    t.setTurn("trn_1", "task_1", "running");
    // The turn row ends first; the record of what it left comes after.
    t.setTurn("trn_1", "task_1", "completed", { unrecorded: true });
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "working", turn: "running" },
      outcome: null,
    });
    t.storeRound("blob", settled());
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "settled", outcome: "done" },
      outcome: OUTCOME,
    });
  });

  it("a round that ends on a question asks for the answer, which is the next send", async () => {
    const t = testPrompts();
    await t.send("blob", "draft the pricing section", ROUND);
    t.setTurn("trn_1", "task_1", "completed");
    const question = {
      ...OUTCOME,
      response: {
        kind: "single_choice" as const,
        markdown: "Pro or Enterprise?",
        options: ["Pro", "Enterprise"],
      },
    };
    t.storeRound("blob", { ...settled(), outcome: question });
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "asking", ask: { kind: "question" } },
      outcome: question,
    });
    expect(capabilitiesOf(t.prompts.get("blob").state, { summoned: false })).toEqual({
      fieldEditable: true,
      removable: true,
      escape: "leave",
      liveDraft: true,
    });
    // The answer continues the same session.
    expect(
      await t.send("blob", "Enterprise", { taskId: "task_1", turnId: "trn_2" }),
    ).toBe(true);
    expect(t.prompts.get("blob")).toMatchObject({
      state: { name: "working", turn: "queued" },
      boundTurnId: "trn_2",
    });
  });

  it("an errored turn waiting on a sign-in still asks for it while its record catches up", async () => {
    const t = testPrompts();
    await t.send("blob", "make it shorter", ROUND);
    t.storeRound("blob", { ...settled(), status: "live", outcome: null });
    t.setAuthRequired("task_1", true);
    t.setTurn("trn_1", "task_1", "error");
    expect(t.prompts.get("blob").state).toEqual({
      name: "asking",
      ask: { kind: "auth" },
    });
  });

  it("runs a retried round again before its record reopens", async () => {
    const t = testPrompts();
    await t.send("blob", "make it shorter", ROUND);
    t.setAuthRequired("task_1", true);
    t.setTurn("trn_1", "task_1", "error");
    // Signed in: the same turn goes back to the queue, its record still
    // saying how the first attempt ended.
    t.setAuthRequired("task_1", false);
    t.setTurn("trn_1", "task_1", "queued");
    expect(t.prompts.get("blob").state).toEqual({ name: "working", turn: "queued" });
    expect(capabilitiesOf(t.prompts.get("blob").state, { summoned: false }).escape).toBe("stop");
  });

  it("a restored round was seen; one that ends this run is new until marked seen", async () => {
    const t = testPrompts();
    t.storeRound("restored", settled());
    t.prompts.restore("restored", "task_1");
    expect(t.prompts.get("restored").seenTurnId).toBe("trn_1");

    await t.send("blob", "make it shorter", ROUND);
    t.setTurn("trn_1", "task_1", "completed");
    expect(t.prompts.get("blob").seenTurnId).toBeNull();
    t.prompts.markSeen("blob");
    expect(t.prompts.get("blob").seenTurnId).toBe("trn_1");
  });

  it("shows only the outcome of the round it is bound to", async () => {
    const t = testPrompts();
    await t.send("blob", "first", ROUND);
    t.setTurn("trn_1", "task_1", "completed");
    t.storeRound("blob", settled());
    await t.send("blob", "second", { taskId: "task_1", turnId: "trn_2" });
    expect(t.prompts.get("blob").outcome).toBeNull();
    t.prompts.unbind("blob");
    expect(t.prompts.get("blob").outcome).toBeNull();
  });
});

describe("review ranges (MET-251)", () => {
  const DOC = "/ws/doc.md";
  const ranges = () => ({ fingerprint: "f", changes: [{ taskId: "task_1", turnId: "trn_1", from: 1, to: 4 }] });

  it("keeps a document's saved ranges across the session's later rounds", async () => {
    const reviewRanges = testReviewRanges({ [DOC]: ranges() });
    const t = testPrompts({ reviewRanges });
    await Promise.resolve();
    await t.send("blob", "one", ROUND);
    t.setTurn("trn_1", "task_1", "completed");
    await t.send("blob", "two", { taskId: "task_1", turnId: "trn_2" });
    expect(reviewRanges.saved.get(DOC)?.changes).toHaveLength(1);
    expect(t.prompts.review.changes(DOC)).toEqual(ranges().changes);
    expect(t.prompts.review.unchecked(DOC)).toBe("f");
  });
});

describe("the pinned session (MET-327)", () => {
  const DOC = "/ws/doc.md";
  /** Send from a widget its node view placed in DOC, as the app does. */
  const sendIn = (t: ReturnType<typeof testPrompts>, blobId: string, round: { taskId: string; turnId: string }) => {
    t.prompts.setDocument(blobId, DOC);
    return t.send(blobId, "hi", round);
  };

  it("pins the session a widget sent to, in the widget's document", async () => {
    const t = testPrompts();
    const heard = vi.fn();
    t.prompts.subscribePins(heard);
    expect(t.prompts.pinned(DOC)).toBeNull();
    await sendIn(t, "blob", ROUND);
    expect(t.prompts.pinned(DOC)).toBe("task_1");
    expect(t.prompts.pinned("/ws/other.md")).toBeNull();
    expect(heard).toHaveBeenCalledTimes(1);
    // Talking to it again is heard too: another of its cards (a queued ask)
    // may be the one to follow the reader now.
    t.prompts.pin(DOC, "task_1");
    expect(heard).toHaveBeenCalledTimes(2);
    // Unpinning what isn't pinned says nothing.
    t.prompts.pin("/ws/other.md", null);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("pins the session of a widget the user engages with", async () => {
    const t = testPrompts();
    await sendIn(t, "blob_a", ROUND);
    await sendIn(t, "blob_b", { taskId: "task_2", turnId: "trn_2" });
    expect(t.prompts.pinned(DOC)).toBe("task_2");
    t.prompts.engage("blob_a");
    expect(t.prompts.pinned(DOC)).toBe("task_1");
    // A widget with no session pins nothing.
    t.prompts.engage("blob_unbound");
    expect(t.prompts.pinned(DOC)).toBe("task_1");
  });

  it("unpins when the pinned session's last widget leaves, and pins it back on its return", async () => {
    // An undo, or an agent's rewrite of the file re-inserting the widget:
    // what took the pin away gives it back.
    const t = testPrompts();
    await sendIn(t, "blob", ROUND);
    t.prompts.removed("blob");
    expect(t.prompts.pinned(DOC)).toBeNull();
    t.prompts.returned("blob");
    expect(t.prompts.pinned(DOC)).toBe("task_1");
  });

  it("doesn't take a pin back from a session pinned while it was gone", async () => {
    const t = testPrompts();
    await sendIn(t, "blob", ROUND);
    t.prompts.removed("blob");
    t.prompts.pin(DOC, "task_9");
    t.prompts.returned("blob");
    expect(t.prompts.pinned(DOC)).toBe("task_9");
  });

  it("keeps the pin while another widget of the session stays", async () => {
    const t = testPrompts();
    await sendIn(t, "blob_a", ROUND);
    await sendIn(t, "blob_b", { taskId: "task_1", turnId: "trn_2" });
    t.prompts.removed("blob_a");
    expect(t.prompts.pinned(DOC)).toBe("task_1");
    t.prompts.removed("blob_b");
    expect(t.prompts.pinned(DOC)).toBeNull();
  });

  it("releases the pin when the widget is unbound, but not another session's", async () => {
    const t = testPrompts();
    await sendIn(t, "blob_a", ROUND);
    await sendIn(t, "blob_b", { taskId: "task_2", turnId: "trn_2" });
    t.prompts.unbind("blob_a");
    expect(t.prompts.pinned(DOC)).toBe("task_2");
    t.prompts.unbind("blob_b");
    expect(t.prompts.pinned(DOC)).toBeNull();
  });

  it("unpins by hand", async () => {
    const t = testPrompts();
    await sendIn(t, "blob", ROUND);
    t.prompts.pin(DOC, null);
    expect(t.prompts.pinned(DOC)).toBeNull();
  });

  it("closes a session's earlier card once a newer one talks to it, and opens it again when that one goes", async () => {
    const t = testPrompts();
    await sendIn(t, "blob_a", ROUND);
    expect(draftClosed(t.prompts.get("blob_a"))).toBe(false);

    // A second card asks the same session (queued behind the first, or later).
    await sendIn(t, "blob_b", { taskId: "task_1", turnId: "trn_2" });
    expect(t.prompts.get("blob_a").superseded).toBe(true);
    expect(draftClosed(t.prompts.get("blob_a"))).toBe(true);
    expect(t.prompts.get("blob_b").superseded).toBe(false);

    // Another session's card leaves both alone.
    await sendIn(t, "blob_c", { taskId: "task_2", turnId: "trn_3" });
    expect(t.prompts.get("blob_b").superseded).toBe(false);

    // The newer card removed, the earlier one is the session's latest again.
    t.prompts.removed("blob_b");
    expect(t.prompts.get("blob_a").superseded).toBe(false);
    t.prompts.returned("blob_b");
    expect(t.prompts.get("blob_a").superseded).toBe(true);

    // Replying from the earlier card: its draft opens, and its send makes
    // it the session's latest card again.
    t.setTurn("trn_1", "task_1", "completed");
    t.prompts.reopen("blob_a");
    expect(draftClosed(t.prompts.get("blob_a"))).toBe(false);
    await sendIn(t, "blob_a", { taskId: "task_1", turnId: "trn_4" });
    expect(t.prompts.get("blob_a").superseded).toBe(false);
    expect(t.prompts.get("blob_b").superseded).toBe(true);
    t.prompts.reopen("blob_b");
    t.prompts.unbind("blob_a");

    // Moved to another session, it no longer holds this one.
    t.prompts.unbind("blob_b");
    expect(t.prompts.get("blob_a").superseded).toBe(false);
  });
});

describe("roundStatus", () => {
  it.each([
    // record, turn row, row gone → where the round stands
    ["live", "queued", false, "queued"],
    ["live", "running", false, "running"],
    // Ended on its turn row, not yet on record: still running.
    ["live", "completed", false, "running"],
    [undefined, "error", false, "running"],
    // Not written yet, or gone for good.
    ["live", undefined, false, undefined],
    ["live", undefined, true, "cancelled"],
    // Ended on record: the record says, unless the turn runs again.
    ["completed", undefined, true, "completed"],
    ["error", "error", false, "error"],
    ["error", "queued", false, "queued"],
  ] as const)("%s record, %s turn, gone %s → %s", (record, turn, gone, expected) => {
    expect(roundStatus(record, turn, gone)).toBe(expected);
  });
});
