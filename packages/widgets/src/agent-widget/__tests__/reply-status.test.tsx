/**
 * What becomes of a widget's reply, under its heading: while the session
 * works, the agent's latest words, else what was sent (as the prompt
 * widget shows its sent prompt); once done, the agent's answer.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty" as const, init: () => {} },
}));

import type { AgentTurn } from "@notefig/shared/agent";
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

function render(status: AgentTurn["status"] | null, sent: string | null) {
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
          sent,
        }),
      ),
    ),
  );
  return container;
}

describe("ReplyStatus", () => {
  it("shows what was sent while the session works, before its own words", () => {
    expect(render("running", "Accepted, with these values:").textContent).toContain("Accepted, with these values:");
  });

  it("shows what was sent before the turn is recorded", () => {
    expect(render(null, "Make it urgent").textContent).toBe("Make it urgent");
  });

  it("says Sent when this run didn't send it (after a reload)", () => {
    expect(render("running", null).textContent).toContain("proposalSent");
  });
});
