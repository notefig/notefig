/**
 * What becomes of a widget's reply, under its heading: while the session
 * works, the agent's latest words, else where the reply is; once done,
 * the agent's answer, from the round's record after a reload.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty" as const, init: () => {} },
}));

import type { AgentTurn } from "@notefig/shared/agent";
import type { StoredRound } from "../../prompt/widgets-service";
import { ReplyStatus } from "../reply-status";
import { fakePromptWidgetHost, withHost } from "../../testing/fake-host";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

const turn = (status: AgentTurn["status"]): AgentTurn => ({
  turnId: "trn_1",
  taskId: "task_1",
  sessionId: "s",
  status,
  startedAt: 0,
});

function render(status: AgentTurn["status"] | null, stored?: StoredRound) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      withHost(
        fakePromptWidgetHost(),
        createElement(ReplyStatus, {
          taskId: "task_1",
          turn: status ? turn(status) : null,
          entries: [],
          permissions: [],
          stored,
        }),
      ),
    ),
  );
  return container;
}

const storedRound = (status: StoredRound["status"], answer: string | null): StoredRound => ({
  turnId: "trn_1",
  taskId: "task_1",
  status,
  prompt: "Accepted.",
  outcome: answer === null ? null : { response: null, summary: answer, error: null, touchedFiles: [] },
});

describe("ReplyStatus", () => {
  it("shows the agent's answer from the round's record once its turn row is gone (a reload)", () => {
    const root = render(null, storedRound("completed", "Created MET-341."));
    expect(root.querySelector('[data-reply-status="completed"]')?.textContent).toBe("Created MET-341.");
  });

  it("shows where a reply is while the turn runs, before the agent's words", () => {
    expect(render("running").textContent).toContain("agentWidgetSent");
  });

  it("shows nothing once neither the turn nor its record is left (kept a week)", () => {
    expect(render(null).textContent).toBe("");
  });

  it("never shows what was sent", () => {
    const root = render(null, storedRound("completed", "Done."));
    expect(root.textContent).not.toContain("Accepted.");
  });
});
