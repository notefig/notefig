/**
 * The proposal's face from plain props: edits go to `update`, an answer to
 * `answer` (made from the reply draft's note), and a widget whose session
 * ended can't be answered.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty" as const, init: () => {} },
}));

import type { ProposalData, ProposalState } from "../kinds/proposal/kind";
import { ProposalFace } from "../kinds/proposal/face";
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

const DATA: ProposalData = {
  title: "Create a ticket in MET",
  summary: "Notifies the MET team.",
  action: "Create ticket",
  fields: [
    { label: "Title", value: "Agent widgets" },
    { label: "Priority", type: "scale", steps: ["Low", "High"], value: "Low" },
  ],
};

function render(props: { state?: ProposalState | null; live?: boolean; note?: string } = {}) {
  const update = vi.fn();
  // What each answer made of the draft's note.
  const actOn = vi.fn();
  const answer = (make: (note: string) => unknown) => {
    const made = make(props.note ?? "") as { state: unknown; reply: string } | null;
    if (made) actOn(made.state, made.reply);
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      withHost(
        fakePromptWidgetHost(),
        createElement(ProposalFace, {
          data: DATA,
          state: props.state ?? null,
          update,
          answer: answer as never,
          live: props.live ?? true,
          waiting: !props.state?.decision,
          phase: "composing",
          header: (heading) => createElement("div", { "data-header": "" }, heading),
        }),
      ),
    ),
  );
  const $ = (selector: string) => container!.querySelector<HTMLElement>(selector);
  return { update, act: actOn, $ };
}

describe("ProposalFace", () => {
  it("records an edit as the user's values", () => {
    const { update, $ } = render();
    act(() => $('[data-proposal-step="High"]')!.click());
    expect(update).toHaveBeenCalledWith({ values: ["Agent widgets", "High"] });
  });

  it("shows the title in the heading, and the summary under it when there is one", () => {
    const { $ } = render();
    expect($("[data-header]")!.textContent).toBe("Create a ticket in MET");
    expect(container!.textContent).toContain("Notifies the MET team.");
  });

  it("shows the user's values, the picked step as picked", () => {
    const { $ } = render({ state: { values: ["Agent widgets", "High"] } });
    expect($('[data-proposal-step="High"]')?.getAttribute("aria-checked")).toBe("true");
    expect($('[data-proposal-step="Low"]')?.getAttribute("aria-checked")).toBe("false");
  });

  it("accepts with the values as they stand, and the reply that lists them", () => {
    const { act: acted, $ } = render({ state: { values: ["Agent widgets", "High"] } });
    expect($('[data-proposal-answer="accept"]')?.textContent).toContain("Create ticket");
    act(() => $('[data-proposal-answer="accept"]')!.click());
    expect(acted).toHaveBeenCalledWith(
      { values: ["Agent widgets", "High"], decision: "accepted" },
      expect.stringContaining("- Priority (edited): High"),
    );
  });

  it("declines with only that", () => {
    const { act: acted, $ } = render();
    act(() => $('[data-proposal-answer="decline"]')!.click());
    expect(acted).toHaveBeenCalledWith({ values: ["Agent widgets", "Low"], decision: "declined" }, "Declined.");
  });

  it("sends the reply draft's note with the answer, and keeps it", () => {
    const { act: acted, $ } = render({ note: " Not yet " });
    act(() => $('[data-proposal-answer="decline"]')!.click());
    expect(acted).toHaveBeenCalledWith(
      { values: ["Agent widgets", "Low"], decision: "declined", note: "Not yet" },
      "Declined.\n\nNot yet",
    );
  });

  it("can't be answered once its session ended", () => {
    const { $ } = render({ live: false });
    expect($("[data-proposal-answer]")).toBeNull();
    expect($("[data-proposal-step]")).toBeNull();
  });

  it("folds once answered: no fields, no answers, and its title in the heading row when no round shows", () => {
    const { $ } = render({ state: { values: ["Agent widgets", "High"], decision: "accepted" } });
    expect($('[data-proposal="accepted"]')).not.toBeNull();
    expect($("[data-header]")?.textContent).toBe(DATA.title);
    expect($("[data-proposal-field]")).toBeNull();
    expect($("[data-proposal-answer]")).toBeNull();
  });
});
