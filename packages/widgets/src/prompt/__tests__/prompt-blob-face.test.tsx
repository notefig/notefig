/**
 * The widget's phase → face mapping. PromptBlobFace is the branchiest part
 * of the widget and, until it was split out of PromptBlob, the part no test
 * could reach: every hook, subscription and side effect now lives in the
 * container, so the face renders from plain objects.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

// react-i18next resolves the hoisted root React copy under vitest (hooks
// break across instances); the face only uses it for labels, so stub it.
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty" as const, init: () => {} },
}));

import { PromptBlobFace, type ChoiceDisplay } from "../ui/prompt-blob";
import type { ProposalDisplay } from "../ui/proposal-form";
import type { WidgetResponse } from "@notefig/shared/agent";
import type { BlobPhase, SessionActivity } from "../state";
import type { PromptWidgetHost } from "../host";
import type { AgentPermissionRequestRow, AgentTaskRow } from "@notefig/shared/agent";
import { fakePromptWidgetHost, withHost } from "../../testing/fake-host";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const noop = () => {};

const record = {
  draft: "draft text",
  boundTurnId: "trn_1",
  boundTaskId: "task_1",
  lastSentPrompt: "the sent prompt",
};

const sendFollowUp = vi.fn();
const pickOption = vi.fn();
const answerPermission = vi.fn();
const autoApprove = vi.fn();
const editProposal = vi.fn();
const resetProposal = vi.fn();
const answerProposal = vi.fn();

const actions = {
  send: noop,
  sendFollowUp,
  pickOption,
  answerPermission,
  autoApprove,
  editProposal,
  resetProposal,
  answerProposal,
  editPrompt: noop,
  retry: noop,
  stop: noop,
  dismiss: noop,
  revertToSlash: noop,
  backspaceDismiss: noop,
  escapeToEditor: noop,
  rebindSession: noop,
  newSession: noop,
  openBoundChat: noop,
  openFile: noop,
  openAgentTab: noop,
};

function render(
  phase: BlobPhase,
  overrides: {
    display?: Partial<{
      touchedFiles: string[];
      widgetResponse: WidgetResponse | null;
      choice: ChoiceDisplay | null;
      proposal: ProposalDisplay | null;
      summary: string | null;
      errorMessage: string | null;
      activeToolLine: string | null;
      assistantTeaser: string | null;
      queueAhead: number;
      sessionActivity: SessionActivity;
      newerCount: number;
      permission: { request: AgentPermissionRequestRow; pending: number } | null;
    }>;
    task?: Partial<AgentTaskRow>;
    /** The widget's session; "task_1" unless given (null: unbound). */
    boundTaskId?: string | null;
    host?: Partial<PromptWidgetHost>;
    draft?: string;
    reference?: { text: string; from: number; to: number } | null;
    clearReference?: () => void;
  } = {},
): string {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      withHost(
        fakePromptWidgetHost(overrides.host),
        createElement(PromptBlobFace, {
          phase,
          record,
          task: overrides.task as AgentTaskRow | undefined,
          boundTaskId: overrides.boundTaskId === undefined ? "task_1" : overrides.boundTaskId,
          workspacePath: "/ws",
          trustName: "Claude Code",
          confirmTrust: false,
          isSending: false,
          display: {
            touchedFiles: [],
            widgetResponse: null,
            summary: null,
            cancelled: false,
            errorMessage: null,
            activeToolLine: null,
            assistantTeaser: null,
            queueAhead: 0,
            changeCounts: new Map(),
            changes: {
              count: 0,
              reviewing: false,
              color: "",
              toggleReview: noop,
              showChanges: noop,
              index: null,
              step: noop,
            },
            ...overrides.display,
          },
          actions,
          reference: overrides.reference ?? null,
          clearReference: overrides.clearReference,
          documentPath: "/ws/doc.md",
          draft: overrides.draft ?? "",
          draftIO: {
            read: () => overrides.draft ?? "",
            write: noop,
            holdsCaret: () => false,
            focus: noop,
            leave: noop,
          },
          // The draft is document content, so the face is handed a content
          // hole rather than rendering a composer of its own.
          draftSlot: createElement("div", { "data-testid": "composer" }),
        }),
      ),
    ),
  );
  return container.textContent ?? "";
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

describe("PromptBlobFace", () => {
  it("shows the composer while composing", () => {
    render("composing");
    expect(container?.querySelector('[data-testid="composer"]')).not.toBeNull();
  });

  it("shows the referenced text's first line in every phase", () => {
    const reference = { text: "first line\nsecond line", from: 2, to: 24 };
    for (const phase of ["composing", "running", "done"] as BlobPhase[]) {
      const text = render(phase, { reference });
      expect(text).toContain("first line");
      expect(text).not.toContain("second line");
      act(() => root?.unmount());
      container?.remove();
    }
  });

  it("the reference chip's remove control calls clearReference", () => {
    const clearReference = vi.fn();
    render("composing", {
      reference: { text: "the passage", from: 2, to: 13 },
      clearReference,
    });
    const button = container?.querySelector(
      'button[aria-label="promptBlobReferenceRemove"]',
    ) as HTMLButtonElement;
    expect(button).toBeTruthy();
    act(() => button.click());
    expect(clearReference).toHaveBeenCalledTimes(1);
  });

  it("offers the remove control only while the next prompt is composable", () => {
    const removeButton = () =>
      container?.querySelector(
        'button[aria-label="promptBlobReferenceRemove"]',
      );
    const reference = { text: "the passage", from: 2, to: 13 };
    // In flight: the quote is a record of what the agent received.
    for (const phase of ["queued", "running"] as BlobPhase[]) {
      render(phase, { reference, clearReference: vi.fn() });
      expect(removeButton()).toBeNull();
      act(() => root?.unmount());
      container?.remove();
    }
    // Settled: the reply composer is live again, so the quote is editable.
    for (const phase of ["composing", "done", "error"] as BlobPhase[]) {
      render(phase, { reference, clearReference: vi.fn() });
      expect(removeButton()).not.toBeNull();
      act(() => root?.unmount());
      container?.remove();
    }
  });

  it("renders no reference line without a captured reference", () => {
    expect(render("composing")).not.toContain("first line");
  });

  it("shows the sent prompt, not the draft, once sent", () => {
    // The draft is cleared on send in the store, but the face must read the
    // sent prompt for every bound phase — showing a stale draft here was the
    // shape of an earlier bug.
    expect(render("queued")).toContain("the sent prompt");
    expect(render("running")).toContain("the sent prompt");
  });

  it("counts the queue only when something is ahead", () => {
    expect(render("queued")).toContain("promptBlobQueued");
    expect(render("queued", { display: { queueAhead: 2 } })).toContain(
      "promptBlobQueuedAhead",
    );
  });

  it("surfaces the live tool line while running", () => {
    expect(
      render("running", { display: { activeToolLine: "Reading foo" } }),
    ).toContain("Reading foo");
  });

  it("shows an answer the agent gave while it goes on working (MET-308)", () => {
    const html = render("running", {
      display: { widgetResponse: { kind: "answer", markdown: "Added the table" } },
    });
    expect(html).toContain("Added the table");
    // Not done: the agent is still going, and can be stopped.
    expect(html).not.toContain("promptBlobDone");
    expect(container?.querySelector('button[aria-label="agentStop"]')).not.toBeNull();
  });

  const question = (
    kind: "single_choice" | "multiple_choice",
    picked: string[] = [],
  ) => ({
    widgetResponse: {
      kind,
      markdown: "Pro or Enterprise?",
      options: ["Pro", "Enterprise"],
    },
    choice: {
      options: ["Pro", "Enterprise"],
      multiple: kind === "multiple_choice",
      picked,
      focused: null,
    },
  });
  const option = (name: string) =>
    container?.querySelector(
      `[data-choice-option="${name}"]`,
    ) as HTMLButtonElement;

  it("the heading's logo is the bound session's harness, even once it left the picker", () => {
    // The fake picker lists no sessions (as for a cancelled one), and its
    // default harness is "claude".
    render("needs-answer", {
      display: question("single_choice"),
      task: { taskId: "task_1", harnessId: "opencode" },
    });
    expect(container?.querySelector('[data-testid="harness-logo-opencode"]')).not.toBeNull();
    expect(container?.querySelector('[data-testid="harness-logo-claude"]')).toBeNull();
  });

  it("a single choice offers a button per option; clicking one picks it", () => {
    pickOption.mockClear();
    const text = render("needs-answer", { display: question("single_choice") });
    expect(text).toContain("Pro or Enterprise?");
    expect(container?.querySelector('[data-choice="single"]')).not.toBeNull();
    act(() => option("Enterprise").click());
    expect(pickOption).toHaveBeenCalledWith("Enterprise");
    // The field stays open for a typed answer instead.
    const draftRow = container?.querySelector("[data-prompt-draft]");
    expect(draftRow?.getAttribute("data-placeholder")).toBe("promptBlobAnswer");
    expect(draftRow?.closest("[hidden]")).toBeNull();
  });

  it("a multiple choice offers checkboxes, and a send arrow once something is picked", () => {
    pickOption.mockClear();
    sendFollowUp.mockClear();
    const send = () =>
      container?.querySelector('button[aria-label="send"]') as HTMLButtonElement | null;
    render("needs-answer", { display: question("multiple_choice") });
    expect(container?.querySelector('[data-choice="multiple"]')).not.toBeNull();
    expect(option("Pro").getAttribute("role")).toBe("checkbox");
    expect(send()).toBeNull();
    act(() => option("Pro").click());
    expect(pickOption).toHaveBeenCalledWith("Pro");
    act(() => root?.unmount());
    container?.remove();

    render("needs-answer", { display: question("multiple_choice", ["Pro"]) });
    expect(option("Pro").getAttribute("data-state")).toBe("checked");
    act(() => send()!.click());
    expect(sendFollowUp).toHaveBeenCalledTimes(1);
  });

  const FIELDS: ProposalDisplay["fields"] = [
    { label: "Title", value: "Agent proposals" },
    { label: "Priority", type: "scale", steps: ["Low", "Medium", "High"], value: "Medium" },
    { label: "Labels", type: "tags", value: ["Feature", "Agents"] },
    { label: "Estimate", type: "number", value: 3, unit: "pts" },
    { label: "Description", type: "markdown", value: "A **form** you edit." },
  ];
  const proposed = (values = FIELDS.map((field) => field.value)) => ({
    widgetResponse: {
      kind: "proposal" as const,
      title: "New Linear ticket",
      markdown: "Accepting creates it in Linear.",
      action: "Create ticket",
      fields: [...FIELDS],
    },
    proposal: { fields: FIELDS, values, action: "Create ticket" },
  });
  const field = (label: string) =>
    container?.querySelector(`[data-proposal-field="${label}"]`) as HTMLElement;
  /** Type into a React-controlled input as a user would. */
  const typeInto = (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("a proposal shows each field in the control its type asks for, and a note field below", () => {
    const text = render("needs-answer", { display: proposed() });
    expect(text).toContain("New Linear ticket");
    expect(text).toContain("Accepting creates it in Linear.");
    expect(field("Title").querySelector("input")?.value).toBe("Agent proposals");
    expect(field("Priority").querySelector('[aria-checked="true"]')?.textContent).toBe("Medium");
    expect(
      [...field("Labels").querySelectorAll("[data-proposal-tag]")].map((tag) => tag.getAttribute("data-proposal-tag")),
    ).toEqual(["Feature", "Agents"]);
    expect(field("Estimate").querySelector("input")?.value).toBe("3");
    expect(field("Estimate").textContent).toContain("pts");
    // Markdown reads rendered (the fake host's slot) until it is opened.
    expect(field("Description").querySelector("textarea")).toBeNull();
    expect(field("Description").textContent).toContain("A **form** you edit.");
    expect(container?.querySelector("[data-prompt-draft]")?.getAttribute("data-placeholder")).toBe(
      "proposalNote",
    );
  });

  it("edits go to the widget, each in its type's shape", () => {
    editProposal.mockClear();
    render("needs-answer", { display: proposed() });
    typeInto(field("Title").querySelector("input")!, "Agent forms");
    expect(editProposal).toHaveBeenLastCalledWith(0, "Agent forms");
    act(() => (field("Priority").querySelector('[data-proposal-step="High"]') as HTMLElement).click());
    expect(editProposal).toHaveBeenLastCalledWith(1, "High");
    act(() => (field("Labels").querySelector('[aria-label="proposalRemoveTag"]') as HTMLElement).click());
    expect(editProposal).toHaveBeenLastCalledWith(2, ["Agents"]);
    typeInto(field("Labels").querySelector("input")!, "Widgets,");
    expect(editProposal).toHaveBeenLastCalledWith(2, ["Feature", "Agents", "Widgets"]);
    typeInto(field("Estimate").querySelector("input")!, "5");
    expect(editProposal).toHaveBeenLastCalledWith(3, 5);
    // Not yet a number: nothing is sent until it reads as one.
    editProposal.mockClear();
    typeInto(field("Estimate").querySelector("input")!, "");
    expect(editProposal).not.toHaveBeenCalled();
    act(() => (field("Description").querySelector("button") as HTMLElement).click());
    expect(field("Description").querySelector("textarea")?.value).toBe("A **form** you edit.");
  });

  it("marks what the user changed, offers the way back, and answers with Accept or Decline", () => {
    answerProposal.mockClear();
    resetProposal.mockClear();
    const values = FIELDS.map((each) => each.value);
    values[1] = "High";
    const text = render("needs-answer", { display: proposed(values) });
    expect(field("Priority").hasAttribute("data-proposal-edited")).toBe(true);
    expect(field("Title").hasAttribute("data-proposal-edited")).toBe(false);
    expect(text).toContain("proposalEdited");
    act(() => (container?.querySelector("[data-proposal] button.underline") as HTMLElement).click());
    expect(resetProposal).toHaveBeenCalledTimes(1);
    const accept = container?.querySelector('[data-proposal-answer="accept"]') as HTMLElement;
    expect(accept.textContent).toContain("Create ticket");
    expect(accept.getAttribute("data-block-control")).toBe("choice");
    act(() => accept.click());
    expect(answerProposal).toHaveBeenLastCalledWith(true);
    act(() => (container?.querySelector('[data-proposal-answer="decline"]') as HTMLElement).click());
    expect(answerProposal).toHaveBeenLastCalledWith(false);
  });

  it("⌘/Ctrl+Enter in a field accepts", () => {
    answerProposal.mockClear();
    render("needs-answer", { display: proposed() });
    act(() => {
      field("Title")
        .querySelector("input")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    expect(answerProposal).toHaveBeenCalledWith(true);
  });

  it("a finished round shows no options", () => {
    render("done", { display: question("single_choice") });
    expect(container?.querySelector("[data-choice]")).toBeNull();
  });

  it("asks a permission with the harness's options as the block's choice controls", () => {
    answerPermission.mockClear();
    const request: AgentPermissionRequestRow = {
      id: "task_1_perm_1",
      taskId: "task_1",
      sessionId: "sess_1",
      title: "git push origin main",
      status: "pending",
      requestedAt: 0,
      options: [
        { optionId: "once", name: "Allow", kind: "allow_once" },
        { optionId: "always", name: "Always allow git push", kind: "allow_always" },
        { optionId: "no", name: "Reject", kind: "reject_once" },
      ],
    };
    const text = render("needs-permission", { display: { permission: { request, pending: 2 } } });
    expect(text).toContain("git push origin main");
    const chips = [
      ...container!.querySelectorAll<HTMLElement>("[data-permission-option], [data-permission-auto]"),
    ];
    // Labelled by kind, numbered as choices (⌥⇧ and a digit), each with its
    // keycap; setting permissions to auto stands where "always allow" was.
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "permissionAllow",
      "permissionAuto",
      "permissionDeny",
    ]);
    for (const chip of chips) {
      expect(chip.getAttribute("data-block-control")).toBe("choice");
      expect(chip.querySelector("[data-control-key]")).not.toBeNull();
    }
    expect(text).toContain("permissionMore");
    act(() => chips[2].click());
    expect(answerPermission).toHaveBeenCalledWith("task_1_perm_1", "no");
    act(() => chips[1].click());
    expect(autoApprove).toHaveBeenCalledOnce();
  });

  it("offers no auto where auto couldn't grant: no allow option, or the app's own consent", () => {
    const ask = (overrides: Partial<AgentPermissionRequestRow>): AgentPermissionRequestRow => ({
      id: "task_1_perm_1",
      taskId: "task_1",
      sessionId: "sess_1",
      title: "Write README.md",
      status: "pending",
      requestedAt: 0,
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "no", name: "Reject", kind: "reject_once" },
      ],
      ...overrides,
    });
    for (const request of [
      ask({ options: [{ optionId: "no", name: "Reject", kind: "reject_once" }] }),
      ask({ consent: true }),
    ]) {
      render("needs-permission", { display: { permission: { request, pending: 1 } } });
      expect(container?.querySelector("[data-permission-option]")).not.toBeNull();
      expect(container?.querySelector("[data-permission-auto]")).toBeNull();
      act(() => root?.unmount());
      container?.remove();
    }
  });

  it("asks nothing while running, or with no request to answer", () => {
    render("running");
    expect(container?.querySelector("[data-permission-option]")).toBeNull();
    act(() => root?.unmount());
    container?.remove();
    render("needs-permission");
    expect(container?.querySelector("[data-permission-option]")).toBeNull();
  });

  it("asks for sign-in only when a task row backs it", () => {
    // needs-auth without a task row must render nothing rather than crash:
    // the row is what AuthCard reads.
    expect(render("needs-auth")).toBe("");
    expect(render("needs-auth", { task: { taskId: "task_1" } })).toContain(
      "agentSignInRequired",
    );
  });

  it("shows the agent's answer when done", () => {
    expect(
      render("done", {
        display: {
          widgetResponse: { kind: "answer", markdown: "All set" },
        },
      }),
    ).toContain("All set");
  });

  it("falls back to the assistant teaser when the turn had no answer", () => {
    expect(
      render("done", { display: { summary: "wrote three files" } }),
    ).toContain("wrote three files");
  });

  it("shows the failure reason on error", () => {
    expect(render("error", { display: { errorMessage: "boom" } })).toContain("boom");
  });
});

describe("the widget's session (MET-284)", () => {
  const session = { title: "Investor intro rewrite", colorSlot: 2, shapeSlot: 7 };
  const marks = () =>
    [...container!.querySelectorAll<HTMLElement>("[data-session-mark]")].map(
      (mark) => mark.closest("button")!,
    );
  const answer: WidgetResponse = { kind: "answer", markdown: "Done.", title: "Tightened the intro" };

  it("a settled widget heads with its title and the session's mark, which opens the chat", () => {
    const text = render("done", { task: session, display: { widgetResponse: answer } });
    expect(text).toContain("Tightened the intro");
    // The session's name is the mark's tooltip, never text on the card.
    expect(text).not.toContain("Investor intro rewrite");
    const [button] = marks();
    expect(marks()).toHaveLength(1);
    expect(button.title).toBe("");
    expect(button.getAttribute("aria-label")).toBe("promptBlobOpenChat");
    const mark = button.querySelector("[data-session-mark]")!;
    expect(mark.getAttribute("data-session-mark")).toBe("2:7");
    expect(mark.innerHTML).toContain("hsl(var(--session-3))");
  });

  it("the mark's tooltip, the app's own, names the session", () => {
    render("done", { task: session, display: { widgetResponse: answer } });
    act(() => marks()[0].focus());
    expect(document.body.querySelector("[role=tooltip]")?.textContent).toBe(
      "Investor intro rewrite",
    );
  });

  it("a working widget's mark ends its status row, after the actions", () => {
    render("running", { task: session });
    // The last of the row's controls; only the ⌥ cue comes after.
    const controls = marks()[0].parentElement!.querySelectorAll("[data-block-control]");
    expect(controls[controls.length - 1]).toBe(marks()[0]);
    expect(marks()).toHaveLength(1);
  });

  const tag = () => container!.querySelector<HTMLElement>("[data-session-tag]")!;
  const tooltipOf = (button: HTMLElement) => {
    act(() => button.focus());
    return document.body.querySelector("[role=tooltip]")?.textContent;
  };

  it("the tag counts the prompts that came after, and its tooltip says the rest", () => {
    render("done", {
      task: session,
      display: {
        widgetResponse: answer,
        sessionActivity: { kind: "working", turnId: "trn_9" },
        newerCount: 2,
      },
      host: { useRoundDocument: () => "/ws/pitch.md" },
    });
    expect(tag().textContent).toBe("promptBlobSessionNewer");
    expect(tag().dataset.sessionTag).toBe("working");
    expect(tooltipOf(tag())).toBe(
      "Investor intro rewritepromptBlobSessionWorkingIn · promptBlobSessionNewer",
    );
  });

  it("a session waiting on the user puts a still dot on the tag, and a chat turn says so", () => {
    render("done", {
      task: session,
      display: { widgetResponse: answer, sessionActivity: { kind: "needs-you", turnId: "trn_9" } },
    });
    expect(tag().querySelector(".bg-warning")).not.toBeNull();
    expect(tag().textContent).toBe("");
    expect(tooltipOf(tag())).toContain("promptBlobSessionNeedsYouInChat");
  });

  it("an idle session with nothing newer is just its mark", () => {
    render("done", {
      task: session,
      display: { widgetResponse: answer, sessionActivity: { kind: "idle" }, newerCount: 0 },
    });
    expect(tag().textContent).toBe("");
    // The mark, and its keycap (hidden until ⌥ is held).
    expect(tag().querySelectorAll(":scope > :not([data-control-key])")).toHaveLength(1);
    expect(tooltipOf(tag())).toBe("Investor intro rewrite");
  });

  it("no line of its own: a working widget's status rides on its tag too", () => {
    render("running", { task: session, display: { sessionActivity: { kind: "queued", count: 1 }, newerCount: 1 } });
    expect(container!.querySelector("[data-session-footer]")).toBeNull();
    expect(tag().textContent).toBe("promptBlobSessionNewer");
  });

  it("a failed widget keeps its session's tag before dismiss: the session lives on", () => {
    render("error", {
      task: session,
      display: { errorMessage: "boom", sessionActivity: { kind: "needs-you", turnId: "trn_9" }, newerCount: 1 },
    });
    expect(tag().querySelector(".bg-warning")).not.toBeNull();
    expect(tag().textContent).toBe("promptBlobSessionNewer");
    const dismiss = container!.querySelector('button[aria-label="promptBlobDismiss"]')!;
    expect(tag().compareDocumentPosition(dismiss) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
