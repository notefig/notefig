import { describe, expect, it } from "vitest";
import {
  COMPOSING,
  capabilitiesOf,
  phaseOf,
  stateFromRound,
  transition,
  type RoundFacts,
  type WidgetEvent,
  type WidgetState,
} from "../machine";

const facts = (overrides: Partial<RoundFacts> = {}): RoundFacts => ({
  turn: "running",
  authRequired: false,
  pendingPermission: false,
  awaitingReply: false,
  compacting: false,
  ...overrides,
});

const STATES: Record<string, WidgetState> = {
  composing: COMPOSING,
  confirmingTrust: { name: "composing", confirmingTrust: true },
  sending: { name: "sending" },
  queued: { name: "working", turn: "queued" },
  running: { name: "working", turn: "running" },
  permission: { name: "asking", ask: { kind: "permission" } },
  auth: { name: "asking", ask: { kind: "auth" } },
  question: { name: "asking", ask: { kind: "question" } },
  done: { name: "settled", outcome: "done" },
  error: { name: "settled", outcome: "error" },
  cancelled: { name: "settled", outcome: "cancelled" },
};

describe("stateFromRound", () => {
  it("keeps a round working while its session compacts, past its turn too", () => {
    expect(stateFromRound(facts({ compacting: true }))).toEqual(STATES.running);
    // A harness whose compaction outlives the turn (Devin).
    expect(stateFromRound(facts({ turn: "completed", compacting: true }))).toEqual(
      STATES.running,
    );
    // A stopped or failed round is over whatever the session still says.
    expect(stateFromRound(facts({ turn: "cancelled", compacting: true }))).toEqual(
      STATES.cancelled,
    );
    expect(stateFromRound(facts({ turn: "error", compacting: true }))).toEqual(STATES.error);
  });

  it("follows the turn's status", () => {
    expect(stateFromRound(facts({ turn: undefined }))).toEqual(COMPOSING);
    expect(stateFromRound(facts({ turn: "queued" }))).toEqual(STATES.queued);
    expect(stateFromRound(facts({ turn: "running" }))).toEqual(STATES.running);
    expect(stateFromRound(facts({ turn: "completed" }))).toEqual(STATES.done);
    expect(stateFromRound(facts({ turn: "error" }))).toEqual(STATES.error);
    expect(stateFromRound(facts({ turn: "cancelled" }))).toEqual(
      STATES.cancelled,
    );
  });

  it("asks for a permission only while the turn runs", () => {
    expect(stateFromRound(facts({ pendingPermission: true }))).toEqual(
      STATES.permission,
    );
    expect(
      stateFromRound(facts({ turn: "queued", pendingPermission: true })),
    ).toEqual(STATES.queued);
  });

  it("asks for a sign-in over anything but a completed turn", () => {
    for (const turn of ["queued", "running", "error", "cancelled"] as const) {
      expect(stateFromRound(facts({ turn, authRequired: true }))).toEqual(
        STATES.auth,
      );
    }
    expect(
      stateFromRound(facts({ turn: "completed", authRequired: true })),
    ).toEqual(STATES.done);
  });

  it("asks a question when the completed round's response awaits a reply", () => {
    expect(
      stateFromRound(facts({ turn: "completed", awaitingReply: true })),
    ).toEqual(STATES.question);
    // Only a completed round ends on its response.
    expect(
      stateFromRound(facts({ turn: "error", awaitingReply: true })),
    ).toEqual(STATES.error);
  });
});

describe("transition", () => {
  const every = (event: WidgetEvent) =>
    Object.fromEntries(
      Object.entries(STATES).map(([name, state]) => [
        name,
        transition(state, event),
      ]),
    );

  it("arms and answers the trust warning only while composing", () => {
    const asked = every({ type: "trustAsked" });
    expect(asked.composing).toEqual(STATES.confirmingTrust);
    expect(asked.confirmingTrust).toBe(STATES.confirmingTrust);
    expect(asked.running).toBe(STATES.running);
    const answered = every({ type: "trustAnswered" });
    expect(answered.confirmingTrust).toEqual(COMPOSING);
    expect(answered.composing).toBe(COMPOSING);
  });

  it("sends from a composer, a settled round or a question, nowhere else", () => {
    const next = every({ type: "sendStarted" });
    for (const name of [
      "composing",
      "confirmingTrust",
      "question",
      "done",
      "error",
      "cancelled",
    ]) {
      expect(next[name]).toEqual(STATES.sending);
    }
    for (const name of ["sending", "queued", "running", "permission", "auth"]) {
      expect(next[name]).toBe(STATES[name]);
    }
  });

  it("leaves sending for the dispatched round, or back to composing", () => {
    expect(
      transition(STATES.sending, {
        type: "dispatched",
        facts: facts({ turn: "queued" }),
      }),
    ).toEqual(STATES.queued);
    expect(transition(STATES.sending, { type: "sendFailed" })).toEqual(
      COMPOSING,
    );
    expect(transition(STATES.done, { type: "sendFailed" })).toBe(STATES.done);
  });

  it("ignores round changes while a send is in flight", () => {
    // A reply's previous round may still settle under it.
    expect(
      transition(STATES.sending, {
        type: "roundChanged",
        facts: facts({ turn: "completed" }),
      }),
    ).toBe(STATES.sending);
  });

  it("follows the round otherwise, keeping the object when nothing moved", () => {
    expect(
      transition(STATES.queued, { type: "roundChanged", facts: facts() }),
    ).toEqual(STATES.running);
    expect(
      transition(STATES.running, { type: "roundChanged", facts: facts() }),
    ).toBe(STATES.running);
  });

  it("unbinding always lands on a fresh composer", () => {
    for (const state of Object.values(STATES)) {
      expect(transition(state, { type: "unbound" })).toEqual(COMPOSING);
    }
  });
});

describe("capabilitiesOf", () => {
  const plain = { summoned: false };

  it("a closed widget's field takes nothing in any state; the rest is its state's", () => {
    for (const state of Object.values(STATES)) {
      const closed = capabilitiesOf(state, { summoned: false, closed: true });
      expect(closed).toEqual({ ...capabilitiesOf(state, plain), fieldEditable: false });
    }
  });

  it("opens the field to a composer, a reply and an answer, nothing else", () => {
    const editable = Object.entries(STATES)
      .filter(([, state]) => capabilitiesOf(state, plain).fieldEditable)
      .map(([name]) => name);
    expect(editable).toEqual([
      "composing",
      "confirmingTrust",
      "question",
      "done",
      "error",
      "cancelled",
    ]);
  });

  it("protects a widget while the agent has a live turn", () => {
    const kept = Object.entries(STATES)
      .filter(([, state]) => !capabilitiesOf(state, plain).removable)
      .map(([name]) => name);
    // A sign-in hold runs nothing until the user signs in.
    expect(kept).toEqual(["sending", "queued", "running", "permission"]);
  });

  it("renders each draft edit only where the face reads the text", () => {
    const live = Object.entries(STATES)
      .filter(([, state]) => capabilitiesOf(state, plain).liveDraft)
      .map(([name]) => name);
    expect(live).toEqual(["sending", "question"]);
  });

  it("Escape stops a live turn, reverts a fresh summon, else leaves", () => {
    expect(capabilitiesOf(COMPOSING, { summoned: true }).escape).toBe("revert");
    expect(capabilitiesOf(COMPOSING, plain).escape).toBe("leave");
    for (const name of ["queued", "running", "permission"]) {
      expect(capabilitiesOf(STATES[name], plain).escape).toBe("stop");
    }
    for (const name of ["sending", "auth", "question", "done", "error"]) {
      expect(capabilitiesOf(STATES[name], plain).escape).toBe("leave");
    }
  });
});

describe("phaseOf", () => {
  it("names each state in the face's vocabulary", () => {
    expect(
      Object.fromEntries(
        Object.entries(STATES).map(([name, state]) => [name, phaseOf(state)]),
      ),
    ).toEqual({
      composing: "composing",
      confirmingTrust: "composing",
      sending: "sending",
      queued: "queued",
      running: "running",
      permission: "needs-permission",
      auth: "needs-auth",
      question: "needs-answer",
      done: "done",
      error: "error",
      cancelled: "done",
    });
  });
});
