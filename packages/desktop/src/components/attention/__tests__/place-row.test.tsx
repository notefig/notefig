import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CoreProvider } from "@notefig/core/react";
import "@/utils/intl";
import { createTestCore } from "@/testing/test-core";
import type { PromptRound } from "@/modules/prompt-rounds";
import type { AttentionItem } from "@/utils/attention";
import { derivePlaces, type Place } from "@/utils/places";
import { PlaceRow } from "../place-row";
import { DayHeaderView } from "../day-header";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const NOW = new Date(2026, 11, 4, 16, 30).getTime();

function render(
  node: ReturnType<typeof createElement>,
  respondPermission = vi.fn(),
  autoApprove = vi.fn(),
) {
  // The agents facade is all a row drives, and an empty transcript all it
  // reads; the rest is a test core.
  const base = createTestCore();
  const stubs: Record<string, unknown> = {
    agents: { task: () => ({ respondPermission, autoApprove }) },
    agentStore: { entriesForTask: () => [] },
  };
  const core = new Proxy(base, {
    get: (target, key) =>
      typeof key === "string" && key in stubs
        ? stubs[key]
        : Reflect.get(target, key),
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(createElement(CoreProvider, { core, children: node })),
  );
  return host;
}

const DOC = "/ws/notefig/release/next.md";

/** next.md with one prompt, running or done, and what is on it. */
function documentPlace(
  status: PromptRound["status"],
  items: AttentionItem[] = [],
): Place {
  const round: PromptRound = {
    turnId: "turn_1",
    taskId: "task_w",
    workspacePath: "/ws/notefig",
    documentPath: DOC,
    prompt: "Draft the release notes",
    status,
    startedAt: NOW - 60_000,
  };
  return derivePlaces({
    documents: [],
    rounds: [round],
    sessions: [],
    runningTurns: [],
    items,
    seen: new Map(),
    startOfToday: NOW - 16 * 3_600_000,
    limit: 10,
  }).today[0];
}

describe("PlaceRow", () => {
  it("lifts a place that waits on the user and answers its approval on the line", () => {
    const item: AttentionItem = {
      id: "agent:permission:req_1",
      target: { kind: "task", id: "task_w" },
      kind: "error",
      taskId: "task_w",
      turnId: "turn_1",
      since: NOW - 30_000,
      workspaceKey: "/ws/notefig",
      ask: "permission",
      permission: {
        id: "perm_1",
        taskId: "task_w",
        sessionId: "s",
        title: "rm -rf *.md `tmp`",
        status: "pending",
        requestedAt: NOW - 30_000,
        options: [
          { optionId: "once", name: "Allow", kind: "allow_once" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      },
    };
    const respond = vi.fn();
    const autoApprove = vi.fn();
    const host = render(
      createElement(PlaceRow, {
        place: documentPlace("running", [item]),
        active: false,
      }),
      respond,
      autoApprove,
    );

    expect(
      host.querySelector("[data-place]")?.getAttribute("data-place-state"),
    ).toBe("needs-you");
    expect(
      host.querySelector("[data-place-line='approval']")?.textContent,
    ).toContain("rm -rf *.md `tmp`");
    act(() =>
      (
        host.querySelector(
          "[data-permission-option='allow_once']",
        ) as HTMLElement
      ).click(),
    );
    expect(respond).toHaveBeenCalledWith("perm_1", {
      outcome: { outcome: "selected", optionId: "once" },
    });
    act(() =>
      (host.querySelector("[data-permission-auto]") as HTMLElement).click(),
    );
    expect(autoApprove).toHaveBeenCalledOnce();
  });

  it("says what a finished prompt left: its files, then its words, or that it finished", () => {
    const result = (overrides: Partial<AttentionItem>): AttentionItem => ({
      id: "prompt-round:turn_1",
      target: { kind: "document", id: DOC },
      kind: "bau",
      taskId: "task_w",
      turnId: "turn_1",
      since: NOW - 30_000,
      workspaceKey: "/ws/notefig",
      ...overrides,
    });
    const line = (item: AttentionItem) => {
      const host = render(
        createElement(PlaceRow, {
          place: documentPlace("completed", [item]),
          active: false,
        }),
      );
      const text = host.querySelector("[data-place-line='new']")?.textContent;
      act(() => root?.unmount());
      root = null;
      return text;
    };
    expect(line(result({ touchedFiles: 2, preview: "Done." }))).toBe(
      "2 files changed · Done.",
    );
    // No words kept (a transcript not loaded since a restart): still news.
    expect(line(result({}))).toBe("Finished");
  });

  it("is a quiet row with its prompt ticked off once nothing is new", () => {
    const host = render(
      createElement(PlaceRow, {
        place: documentPlace("completed"),
        active: true,
      }),
    );
    expect(
      host.querySelector("[data-place]")?.getAttribute("data-place-state"),
    ).toBe("quiet");
    expect(
      host.querySelector("[data-place-line='done']")?.textContent,
    ).toContain("Draft the release notes");
    expect(host.textContent).toContain("next.md");
  });
});

describe("DayHeaderView", () => {
  it("leads with what waits on the user, then what the day added up to", () => {
    const hours: number[] = Array.from({ length: 24 }, (_, hour) =>
      hour === 9 ? 3 : hour === 16 ? 2 : 0,
    );
    const host = render(
      createElement(DayHeaderView, {
        now: NOW,
        prompts: 5,
        counts: { waiting: 1, running: 1 },
        glances: [{ kind: "day", turnsByHour: hours }],
        labelOf: (id: string) => id,
      }),
    );
    expect(host.textContent).toContain("1 waiting on you");
    expect(host.textContent).toContain("5 prompts · 1 running");
    expect(
      host.querySelector("[data-glance]")?.getAttribute("data-glance"),
    ).toBe("day");
  });

  it("says the day is quiet when nothing has happened", () => {
    const host = render(
      createElement(DayHeaderView, {
        now: NOW,
        prompts: 0,
        counts: { waiting: 0, running: 0 },
        glances: [],
        labelOf: (id: string) => id,
      }),
    );
    expect(host.textContent).toContain("Nothing yet today");
  });
});
