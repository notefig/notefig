import { describe, it, expect, vi } from "vitest";

import type {
  AgentEntry,
  AgentTaskRow,
  AgentTurn,
  ToolCallUpdate,
} from "@notefig/shared/agent";
import {
  deriveActiveToolLine,
  deriveLatestAssistantLine,
  deriveTouchedFiles,
  deriveQueuePosition,
  deriveSessionActivity,
  newerPromptCount,
  deriveComposerButton,
  deriveComposerKeyAction,
  deriveWidgetResponse,
  deriveDoneLine,
  composeChoiceAnswer,
  composeProposalAnswer,
  formatProposalValue,
  deriveChoiceKey,
  ENTERED_FROM_ABOVE,
  widgetPromptTarget,
  blobCardClass,
} from "../state";

function turn(overrides: Partial<AgentTurn> = {}): AgentTurn {
  return {
    turnId: "trn_1",
    taskId: "task_1",
    sessionId: "s",
    status: "running",
    startedAt: 0,
    ...overrides,
  };
}

function task(overrides: Partial<AgentTaskRow> = {}): AgentTaskRow {
  return {
    taskId: "task_1",
    workspacePath: "/ws",
    title: "t",
    status: "running",
    harnessId: "claude-code",
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function toolEntry(id: string, toolCall: Partial<ToolCallUpdate>): AgentEntry {
  return {
    id,
    taskId: "task_1",
    turnId: "trn_1",
    type: "tool_call",
    toolCall: { toolCallId: id, ...toolCall } as ToolCallUpdate,
    createdAt: 0,
  };
}

describe("deriveActiveToolLine", () => {
  it("picks the latest in-flight call, labeling title and file", () => {
    const entries = [
      toolEntry("evt_1", { title: "Read file", status: "completed" }),
      toolEntry("evt_2", {
        title: "Edit",
        status: "in_progress",
        locations: [{ path: "/ws/docs/pricing.md" }],
      }),
    ];
    expect(deriveActiveToolLine(entries)).toBe("Edit · pricing.md");
  });

  it("never returns an empty string (blank labels would reserve blank space)", () => {
    expect(
      deriveActiveToolLine([
        toolEntry("evt_1", { title: "  ", status: "in_progress" }),
      ]),
    ).toBeNull();
  });

  it("falls back to title alone, and to null when nothing is in flight", () => {
    expect(
      deriveActiveToolLine([
        toolEntry("evt_1", { title: "Search", status: "pending" }),
      ]),
    ).toBe("Search");
    expect(
      deriveActiveToolLine([
        toolEntry("evt_1", { title: "Search", status: "completed" }),
      ]),
    ).toBeNull();
    expect(deriveActiveToolLine([])).toBeNull();
  });
});

function assistantEntry(id: string, text: string | undefined): AgentEntry {
  return {
    id,
    taskId: "task_1",
    turnId: "trn_1",
    type: "assistant",
    text,
    createdAt: 0,
  };
}

describe("deriveLatestAssistantLine", () => {
  it("picks the latest assistant entry's trimmed text", () => {
    const entries = [
      assistantEntry("evt_1", "first draft"),
      toolEntry("evt_2", { title: "Edit", status: "completed" }),
      assistantEntry("evt_3", "  latest text  "),
    ];
    expect(deriveLatestAssistantLine(entries)).toBe("latest text");
  });

  it("does not fall back to an earlier assistant entry when the latest one is blank", () => {
    const entries = [
      assistantEntry("evt_1", "earlier text"),
      assistantEntry("evt_2", "   "),
    ];
    expect(deriveLatestAssistantLine(entries)).toBeNull();
  });

  it("never returns an empty string for whitespace-only text", () => {
    expect(
      deriveLatestAssistantLine([assistantEntry("evt_1", "   ")]),
    ).toBeNull();
    expect(
      deriveLatestAssistantLine([assistantEntry("evt_1", undefined)]),
    ).toBeNull();
  });

  it("returns null for an empty entries array", () => {
    expect(deriveLatestAssistantLine([])).toBeNull();
  });
});

describe("deriveTouchedFiles", () => {
  it("includes mutating kinds and diff-content calls, deduped", () => {
    const entries = [
      toolEntry("evt_1", {
        kind: "edit",
        status: "completed",
        locations: [{ path: "/ws/a.md" }],
      }),
      toolEntry("evt_2", {
        kind: "other",
        status: "completed",
        content: [{ type: "diff", path: "/ws/a.md", newText: "x" }],
        locations: [{ path: "/ws/a.md" }],
      }),
      toolEntry("evt_3", {
        kind: "delete",
        status: "completed",
        locations: [{ path: "/ws/b.md" }],
      }),
    ];
    expect(deriveTouchedFiles(entries, "/ws")).toEqual([
      "/ws/a.md",
      "/ws/b.md",
    ]);
  });

  it("excludes reads/searches and resolves relative diff paths", () => {
    const entries = [
      toolEntry("evt_1", {
        kind: "read",
        status: "completed",
        locations: [{ path: "/ws/read-only.md" }],
      }),
      toolEntry("evt_2", {
        kind: "edit",
        status: "completed",
        content: [{ type: "diff", path: "notes/c.md", newText: "x" }],
      }),
      toolEntry("evt_3", {
        kind: "edit",
        status: "completed",
        content: [{ type: "diff", path: "./notes/../d.md", newText: "x" }],
      }),
    ];
    expect(deriveTouchedFiles(entries, "/ws")).toEqual([
      "/ws/notes/c.md",
      "/ws/d.md",
    ]);
  });
});

describe("deriveComposerKeyAction", () => {
  it("Enter without Shift always sends, regardless of draft/revert state", () => {
    expect(
      deriveComposerKeyAction({
        key: "Enter",
        shiftKey: false,
        draftEmpty: false,
        canRevert: false,
        inFlight: false,
      }),
    ).toEqual({ type: "send" });
    expect(
      deriveComposerKeyAction({
        key: "Enter",
        shiftKey: false,
        draftEmpty: true,
        canRevert: true,
        inFlight: false,
      }),
    ).toEqual({ type: "send" });
  });

  it("Shift+Enter is not a submit", () => {
    expect(
      deriveComposerKeyAction({
        key: "Enter",
        shiftKey: true,
        draftEmpty: false,
        canRevert: false,
        inFlight: false,
      }),
    ).toEqual({ type: "none" });
  });

  it("Escape reverts only when the draft is empty and revert is available", () => {
    expect(
      deriveComposerKeyAction({
        key: "Escape",
        shiftKey: false,
        draftEmpty: true,
        canRevert: true,
        inFlight: false,
      }),
    ).toEqual({ type: "revert" });
    expect(
      deriveComposerKeyAction({
        key: "Escape",
        shiftKey: false,
        draftEmpty: false,
        canRevert: true,
        inFlight: false,
      }),
    ).toEqual({ type: "escape" });
    expect(
      deriveComposerKeyAction({
        key: "Escape",
        shiftKey: false,
        draftEmpty: true,
        canRevert: false,
        inFlight: false,
      }),
    ).toEqual({ type: "escape" });
  });

  it("Escape with a turn in flight is cancel, beating revert/escape (MET-94)", () => {
    for (const draftEmpty of [false, true]) {
      for (const canRevert of [false, true]) {
        expect(
          deriveComposerKeyAction({
            key: "Escape",
            shiftKey: false,
            draftEmpty,
            canRevert,
            inFlight: true,
          }),
        ).toEqual({ type: "cancel" });
      }
    }
  });

  it("Enter still sends (queues) while a turn is in flight", () => {
    expect(
      deriveComposerKeyAction({
        key: "Enter",
        shiftKey: false,
        draftEmpty: false,
        canRevert: false,
        inFlight: true,
      }),
    ).toEqual({ type: "send" });
  });

  it('"/" reverts only on an empty, revertible composer ("//" path)', () => {
    expect(
      deriveComposerKeyAction({
        key: "/",
        shiftKey: false,
        draftEmpty: true,
        canRevert: true,
        inFlight: false,
      }),
    ).toEqual({ type: "revert" });
    expect(
      deriveComposerKeyAction({
        key: "/",
        shiftKey: false,
        draftEmpty: false,
        canRevert: true,
        inFlight: false,
      }),
    ).toEqual({ type: "none" });
    expect(
      deriveComposerKeyAction({
        key: "/",
        shiftKey: false,
        draftEmpty: true,
        canRevert: false,
        inFlight: false,
      }),
    ).toEqual({ type: "none" });
  });

  it("other keys are no-ops", () => {
    expect(
      deriveComposerKeyAction({
        key: "a",
        shiftKey: false,
        draftEmpty: true,
        canRevert: true,
        inFlight: false,
      }),
    ).toEqual({ type: "none" });
  });

  it("backtick and arrow keys are never intercepted (MET-90)", () => {
    for (const key of [
      "`",
      "~",
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
    ]) {
      for (const shiftKey of [false, true]) {
        for (const draftEmpty of [false, true]) {
          for (const canRevert of [false, true]) {
            for (const inFlight of [false, true]) {
              expect(
                deriveComposerKeyAction({
                  key,
                  shiftKey,
                  draftEmpty,
                  canRevert,
                  inFlight,
                }),
              ).toEqual({ type: "none" });
            }
          }
        }
      }
    }
  });

  it("Backspace dismisses on an empty, dismissable composer", () => {
    expect(
      deriveComposerKeyAction({
        key: "Backspace",
        shiftKey: false,
        draftEmpty: true,
        canRevert: true,
        inFlight: false,
      }),
    ).toEqual({ type: "backspaceDismiss" });
    // Non-empty draft: default behavior (deletes a character).
    expect(
      deriveComposerKeyAction({
        key: "Backspace",
        shiftKey: false,
        draftEmpty: false,
        canRevert: true,
        inFlight: false,
      }),
    ).toEqual({ type: "none" });
    // canDismiss is broader than canRevert: a widget restored from a saved
    // marker is not summoned (no "/" to revert to) but still dismisses.
    expect(
      deriveComposerKeyAction({
        key: "Backspace",
        shiftKey: false,
        draftEmpty: true,
        canRevert: false,
        canDismiss: true,
        inFlight: false,
      }),
    ).toEqual({ type: "backspaceDismiss" });
    // ...and defaults to canRevert for callers that predate the split.
    expect(
      deriveComposerKeyAction({
        key: "Backspace",
        shiftKey: false,
        draftEmpty: true,
        canRevert: false,
        inFlight: false,
      }),
    ).toEqual({ type: "none" });
    // A widget whose host withheld dismissal (reply row) stays put.
    expect(
      deriveComposerKeyAction({
        key: "Backspace",
        shiftKey: false,
        draftEmpty: true,
        canRevert: true,
        canDismiss: false,
        inFlight: false,
      }),
    ).toEqual({ type: "none" });
  });
});

describe("deriveComposerButton", () => {
  it("is Stop while running with an empty draft", () => {
    expect(
      deriveComposerButton({
        isRunning: true,
        draftEmpty: true,
        inputsDisabled: false,
      }),
    ).toEqual({ mode: "stop", enabled: true });
  });

  it("flips to Send when text is typed mid-turn", () => {
    expect(
      deriveComposerButton({
        isRunning: true,
        draftEmpty: false,
        inputsDisabled: false,
      }),
    ).toEqual({ mode: "send", enabled: true });
  });

  it("is a plain Send when idle, disabled until there is a draft", () => {
    expect(
      deriveComposerButton({
        isRunning: false,
        draftEmpty: true,
        inputsDisabled: false,
      }),
    ).toEqual({ mode: "send", enabled: false });
    expect(
      deriveComposerButton({
        isRunning: false,
        draftEmpty: false,
        inputsDisabled: false,
      }),
    ).toEqual({ mode: "send", enabled: true });
  });

  it("session/load window disables Send even with a draft", () => {
    expect(
      deriveComposerButton({
        isRunning: false,
        draftEmpty: false,
        inputsDisabled: true,
      }),
    ).toEqual({ mode: "send", enabled: false });
  });
});

describe("deriveQueuePosition", () => {
  it("counts queued turns ahead of mine on the same task", () => {
    const turns = [
      turn({ turnId: "trn_1", status: "running" }),
      turn({ turnId: "trn_2", status: "queued" }),
      turn({ turnId: "trn_3", status: "queued" }),
      turn({ turnId: "trn_4", status: "queued" }),
    ];
    expect(deriveQueuePosition(turns, "trn_4")).toBe(2);
    expect(deriveQueuePosition(turns, "trn_2")).toBe(0);
  });
});

describe("deriveSessionActivity (MET-284)", () => {
  const task = {} as AgentTaskRow;
  const activity = (
    taskTurns: AgentTurn[],
    extra: Partial<Parameters<typeof deriveSessionActivity>[0]> = {},
  ) =>
    deriveSessionActivity({ task, taskTurns, pendingPermission: false, ownTurnId: "trn_1", ...extra });

  it("is idle with nothing in flight, or no session", () => {
    expect(activity([turn({ status: "completed" })])).toEqual({ kind: "idle" });
    expect(activity([], { task: undefined })).toEqual({ kind: "idle" });
  });

  it("names the running turn, unless it is the widget's own", () => {
    expect(activity([turn({ turnId: "trn_2" })])).toEqual({ kind: "working", turnId: "trn_2" });
    expect(activity([turn({ turnId: "trn_1" })])).toEqual({ kind: "idle" });
  });

  it("counts the queued prompts that aren't the widget's own", () => {
    const turns = [
      turn({ turnId: "trn_1", status: "queued" }),
      turn({ turnId: "trn_2", status: "queued" }),
      turn({ turnId: "trn_3", status: "queued" }),
    ];
    // The widget's own prompt is first in line: its face says so.
    expect(activity(turns)).toEqual({ kind: "idle" });
    expect(activity(turns, { ownTurnId: "trn_9" })).toEqual({ kind: "queued", count: 3 });
    expect(activity(turns.slice(1))).toEqual({ kind: "queued", count: 2 });
  });

  it("puts the user first: a waiting permission or a sign-in outranks working", () => {
    const running = [turn({ turnId: "trn_2" }), turn({ turnId: "trn_3", status: "queued" })];
    expect(activity(running, { pendingPermission: true })).toEqual({ kind: "needs-you", turnId: "trn_2" });
    expect(activity([], { task: { authRequired: true } as AgentTaskRow })).toEqual({
      kind: "needs-you",
      turnId: null,
    });
  });

  it("points a sign-in at the prompt it interrupted, which failed on it", () => {
    const signIn = { task: { authRequired: true } as AgentTaskRow, ownTurnId: "trn_9" };
    const turns = [
      turn({ turnId: "trn_2", status: "error" }),
      turn({ turnId: "trn_3", status: "error" }),
      turn({ turnId: "trn_4", status: "queued" }),
    ];
    // The newest errored turn is the held one, not the prompt queued behind it.
    expect(activity(turns, signIn)).toEqual({ kind: "needs-you", turnId: "trn_3" });
    // With nothing errored, the first queued prompt is what waits.
    expect(activity([turn({ turnId: "trn_4", status: "queued" })], signIn)).toEqual({
      kind: "needs-you",
      turnId: "trn_4",
    });
  });

  it("leaves a sign-in to the face of a widget whose own turn hasn't completed", () => {
    const signIn = { task: { authRequired: true } as AgentTaskRow };
    expect(activity([turn({ turnId: "trn_1", status: "error" })], signIn)).toEqual({ kind: "idle" });
    // Queued behind the held prompt: its face asks for the sign-in too.
    const behind = [turn({ turnId: "trn_0", status: "error" }), turn({ turnId: "trn_1", status: "queued" })];
    expect(activity(behind, signIn)).toEqual({ kind: "idle" });
    // Completed long ago: the footer is where the user hears of it.
    const done = [turn({ turnId: "trn_1", status: "completed" }), turn({ turnId: "trn_2", status: "error" })];
    expect(activity(done, signIn)).toEqual({ kind: "needs-you", turnId: "trn_2" });
  });

  it("leaves a wait on the widget's own turn to its face", () => {
    expect(activity([turn({ turnId: "trn_1" })], { pendingPermission: true })).toEqual({ kind: "idle" });
  });
});

describe("newerPromptCount (MET-284)", () => {
  it("counts the prompts sent after the widget's, zero when either side is unknown", () => {
    expect(newerPromptCount({ promptCount: 5 }, 3)).toBe(2);
    expect(newerPromptCount({ promptCount: 3 }, 3)).toBe(0);
    expect(newerPromptCount({}, 3)).toBe(0);
    expect(newerPromptCount({ promptCount: 5 }, null)).toBe(0);
    expect(newerPromptCount(undefined, 3)).toBe(0);
  });
});

describe("deriveWidgetResponse", () => {
  const respond = (id: string, rawInput: unknown) =>
    toolEntry(id, {
      title: "widget_respond",
      rawInput,
    } as Partial<ToolCallUpdate>);

  it("returns the parsed response from a widget_respond tool_call entry", () => {
    const entries = [
      assistantEntry("evt_1", "working on it"),
      respond("evt_2", {
        kind: "answer",
        markdown: "Here you go.",
        title: "Summary",
      }),
    ];
    expect(deriveWidgetResponse(entries)).toEqual({
      kind: "answer",
      markdown: "Here you go.",
      title: "Summary",
    });
  });

  it("last write wins when the agent calls the tool twice", () => {
    const entries = [
      respond("evt_1", { kind: "answer", markdown: "first draft" }),
      respond("evt_2", { kind: "issue", markdown: "actually, a blocker" }),
    ];
    expect(deriveWidgetResponse(entries)?.kind).toBe("issue");
    expect(deriveWidgetResponse(entries)?.markdown).toBe("actually, a blocker");
  });

  it("skips malformed or missing rawInput and falls back to an earlier valid call", () => {
    const entries = [
      respond("evt_1", { kind: "answer", markdown: "the real one" }),
      respond("evt_2", { kind: "nonsense", markdown: "" }),
      respond("evt_3", undefined),
    ];
    expect(deriveWidgetResponse(entries)?.markdown).toBe("the real one");
  });

  it("skips a call the tool refused, falling back to an earlier delivered one", () => {
    const refused = (id: string, markdown: string) =>
      toolEntry(id, {
        title: "widget_respond",
        status: "failed",
        rawInput: { kind: "answer", markdown },
      } as Partial<ToolCallUpdate>);
    expect(deriveWidgetResponse([refused("evt_1", "before naming")])).toBeNull();
    const entries = [
      respond("evt_1", { kind: "answer", markdown: "delivered" }),
      refused("evt_2", "refused"),
    ];
    expect(deriveWidgetResponse(entries)?.markdown).toBe("delivered");
  });

  it("ignores other tool calls and returns null when no response exists", () => {
    const entries = [
      toolEntry("evt_1", {
        title: "author_blob",
        rawInput: { kind: "answer", markdown: "not me" },
      } as Partial<ToolCallUpdate>),
      assistantEntry("evt_2", "plain chat text"),
    ];
    expect(deriveWidgetResponse(entries)).toBeNull();
    expect(deriveWidgetResponse([])).toBeNull();
  });
});

/** The real host's relativeTreePath, in the posix spelling these cases use —
 *  including the sibling-prefix rule ("/ws-other" is not inside "/ws"). */
const toRelativePath = (root: string, absolute: string) =>
  absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : undefined;

describe("widgetPromptTarget", () => {
  it("slices the document path to workspace-relative", () => {
    expect(
      widgetPromptTarget({
        documentPath: "/ws/docs/pricing.md",
        workspacePath: "/ws",
        pos: 42,
        docContentSize: 100,
        isDocEmpty: false,
        toRelativePath,
      }),
    ).toEqual({ path: "docs/pricing.md", pos: 42, isDocEmpty: false });
  });

  it("passes a path outside the workspace through untouched", () => {
    expect(
      widgetPromptTarget({
        documentPath: "/elsewhere/a.md",
        workspacePath: "/ws",
        pos: 1,
        docContentSize: 5,
        isDocEmpty: false,
        toRelativePath,
      }).path,
    ).toBe("/elsewhere/a.md");
  });

  it("does not treat a sibling-prefix directory as inside the workspace", () => {
    expect(
      widgetPromptTarget({
        documentPath: "/ws-other/a.md",
        workspacePath: "/ws",
        pos: 1,
        docContentSize: 5,
        isDocEmpty: false,
        toRelativePath,
      }).path,
    ).toBe("/ws-other/a.md");
  });

  it("falls back to end-of-doc when the node view has no position", () => {
    expect(
      widgetPromptTarget({
        documentPath: "/ws/a.md",
        workspacePath: "/ws",
        pos: undefined,
        docContentSize: 77,
        isDocEmpty: true,
        toRelativePath,
      }),
    ).toEqual({ path: "a.md", pos: 77, isDocEmpty: true });
  });

  it("carries a captured selection reference through to the target", () => {
    const reference = { text: "the passage", from: 3, to: 14 };
    expect(
      widgetPromptTarget({
        documentPath: "/ws/a.md",
        workspacePath: "/ws",
        pos: 20,
        docContentSize: 100,
        isDocEmpty: false,
        reference,
        toRelativePath,
      }),
    ).toEqual({ path: "a.md", pos: 20, isDocEmpty: false, reference });
  });

  it("omits the reference key entirely when there is none", () => {
    const target = widgetPromptTarget({
      documentPath: "/ws/a.md",
      workspacePath: "/ws",
      pos: 20,
      docContentSize: 100,
      isDocEmpty: false,
      reference: null,
      toRelativePath,
    });
    expect("reference" in target).toBe(false);
  });
});

describe("deriveDoneLine", () => {
  const labels = {
    done: "Done",
    stopped: "Stopped",
    issue: "Issue",
  };
  const base = {
    fallbackText: null,
    cancelled: false,
    expanded: false,
    labels,
  };

  it("collapsed line prefers title, then markdown, then fallback, then label", () => {
    expect(
      deriveDoneLine({
        ...base,
        response: { kind: "answer", markdown: "Full text.", title: "Summary" },
      }).summary,
    ).toBe("Summary");
    expect(
      deriveDoneLine({
        ...base,
        response: { kind: "answer", markdown: "Full text." },
      }).summary,
    ).toBe("Full text.");
    expect(
      deriveDoneLine({ ...base, response: null, fallbackText: "last words" })
        .summary,
    ).toBe("last words");
    expect(deriveDoneLine({ ...base, response: null }).summary).toBe("Done");
    expect(
      deriveDoneLine({ ...base, response: null, cancelled: true }).summary,
    ).toBe("Stopped");
  });

  it("expanded line shows the heading only, so it doesn't echo the body", () => {
    expect(
      deriveDoneLine({
        ...base,
        expanded: true,
        response: { kind: "answer", markdown: "Full text." },
      }).summary,
    ).toBe("Done");
    expect(
      deriveDoneLine({
        ...base,
        expanded: true,
        response: { kind: "issue", markdown: "A blocker." },
      }).summary,
    ).toBe("Issue");
    expect(
      deriveDoneLine({
        ...base,
        expanded: true,
        response: { kind: "issue", markdown: "A blocker.", title: "Bad ref" },
      }).summary,
    ).toBe("Bad ref");
  });

  it("body is the response markdown, else the assistant fallback, else null", () => {
    expect(
      deriveDoneLine({
        ...base,
        response: { kind: "answer", markdown: "md" },
        fallbackText: "chat",
      }).body,
    ).toBe("md");
    expect(
      deriveDoneLine({ ...base, response: null, fallbackText: "chat" }).body,
    ).toBe("chat");
    expect(deriveDoneLine({ ...base, response: null }).body).toBeNull();
  });

  it("reads the response's kind; no response reads as an answer", () => {
    expect(
      deriveDoneLine({ ...base, response: { kind: "issue", markdown: "x" } })
        .kind,
    ).toBe("issue");
    expect(
      deriveDoneLine({ ...base, response: { kind: "single_choice", markdown: "x", options: ["a", "b"] } })
        .kind,
    ).toBe("single_choice");
    expect(deriveDoneLine({ ...base, response: null }).kind).toBe("answer");
  });

  it("a choice question is its own heading, collapsed or not, with nothing to expand", () => {
    for (const kind of ["single_choice", "multiple_choice"] as const) {
      for (const expanded of [false, true]) {
        expect(
          deriveDoneLine({
            ...base,
            expanded,
            response: {
              kind,
              markdown: "Which tier?",
              title: "Tier",
              options: ["Pro", "Team"],
            },
          }),
        ).toEqual({ summary: "Which tier?", body: null, kind });
      }
    }
  });
});

describe("composeChoiceAnswer", () => {
  it("sends one pick plainly, several as a list, and a typed note after", () => {
    expect(composeChoiceAnswer(["Pro"], "")).toBe("Pro");
    expect(composeChoiceAnswer(["Pro", "Team"], "")).toBe("- Pro\n- Team");
    expect(composeChoiceAnswer(["Pro"], "  monthly only ")).toBe(
      "Pro\n\nmonthly only",
    );
  });

  it("with nothing picked, is the typed answer alone", () => {
    expect(composeChoiceAnswer([], " Neither ")).toBe("Neither");
    expect(composeChoiceAnswer([], "")).toBe("");
  });
});

describe("composeProposalAnswer", () => {
  const FIELDS = [
    { label: "Title", value: "Agent proposals" },
    { label: "Priority", type: "scale" as const, steps: ["Low", "High"], value: "Low" },
    { label: "Labels", type: "tags" as const, value: ["Feature"] },
    { label: "Estimate", type: "number" as const, value: 3, unit: "pts" },
    { label: "Body", type: "markdown" as const, value: "One.\n\n- two" },
  ];
  const agents = FIELDS.map((field) => field.value);

  it("accepted: every value, the edited ones marked with what they replaced, then the note", () => {
    const values = [...agents];
    values[1] = "High";
    values[2] = ["Feature", "Agents"];
    expect(
      composeProposalAnswer({ fields: FIELDS, values, accepted: true, note: " ship it " }),
    ).toBe(
      [
        "Accepted, with these values:",
        "",
        "- Title: Agent proposals",
        "- Priority (edited): High",
        "  (was: Low)",
        "- Labels (edited): Feature, Agents",
        "  (was: Feature)",
        "- Estimate: 3 pts",
        "- Body:",
        "    One.",
        "    ",
        "    - two",
        "",
        "ship it",
      ].join("\n"),
    );
  });

  it("declined: only that, and the note", () => {
    expect(composeProposalAnswer({ fields: FIELDS, values: agents, accepted: false, note: "" })).toBe(
      "Declined.",
    );
    expect(
      composeProposalAnswer({ fields: FIELDS, values: agents, accepted: false, note: "Not now" }),
    ).toBe("Declined.\n\nNot now");
  });

  it("formats tags and numbers as text", () => {
    expect(formatProposalValue({}, ["a", "b"])).toBe("a, b");
    expect(formatProposalValue({ unit: "days" }, 2)).toBe("2 days");
    expect(formatProposalValue({}, 2.5)).toBe("2.5");
  });
});

describe("blobCardClass", () => {
  it("done rests muted; a flagged issue borrows the warning error treatment", () => {
    expect(blobCardClass("done", false)).toBe("border-border/60 bg-card/80");
    expect(blobCardClass("done", true)).toBe("border-warning/40 bg-card/80");
  });

  it("active phases keep the raised card; attention states get their washes", () => {
    expect(blobCardClass("running", false)).toContain("shadow-lg");
    expect(blobCardClass("running", false)).toContain("border-border bg-card");
    expect(blobCardClass("needs-auth", false)).toContain("border-warning/40");
    expect(blobCardClass("needs-permission", false)).toContain("from-muted/40");
    expect(blobCardClass("needs-answer", false)).toContain("from-muted/40");
    // Issue-ness only matters at rest — an active phase ignores it.
    expect(blobCardClass("running", true)).toBe(
      blobCardClass("running", false),
    );
  });
});

describe("deriveChoiceKey", () => {
  const key = (
    pressed: string,
    over: Partial<Parameters<typeof deriveChoiceKey>[0]> = {},
  ) =>
    deriveChoiceKey({
      key: pressed,
      focused: 0,
      count: 3,
      multiple: false,
      picked: 0,
      draftEmpty: true,
      ...over,
    });

  it("moves onto the last option with ↑ from an empty field, and nothing else", () => {
    expect(key("ArrowUp", { focused: null })).toEqual({ focus: 2, consumed: true });
    expect(key("ArrowUp", { focused: null, draftEmpty: false })).toBeNull();
    expect(key(ENTERED_FROM_ABOVE, { focused: null, draftEmpty: false })).toEqual({
      focus: 0,
      consumed: true,
    });
    for (const other of ["ArrowDown", "ArrowLeft", "1", " ", "Enter"]) {
      expect(key(other, { focused: null })).toBeNull();
    }
  });

  it("steps with ←/→, wrapping, and goes back to the field with Escape", () => {
    expect(key("ArrowRight", { focused: 2 })).toEqual({ focus: 0, consumed: true });
    expect(key("ArrowLeft", { focused: 0 })).toEqual({ focus: 2, consumed: true });
    expect(key("Escape")).toEqual({ focus: null, consumed: true });
  });

  it("steps with ↑/↓ along the options and on into the field", () => {
    expect(key("ArrowUp", { focused: 2 })).toEqual({ focus: 1, consumed: true });
    expect(key("ArrowDown", { focused: 0 })).toEqual({ focus: 1, consumed: true });
    expect(key("ArrowDown", { focused: 2 })).toEqual({ focus: null, consumed: true });
  });

  it("leaves upward from the first option, and to type, without taking the key", () => {
    expect(key("ArrowUp")).toEqual({ focus: null, consumed: false });
    expect(key("x")).toEqual({ focus: null, consumed: false });
    expect(key("Backspace")).toEqual({ focus: null, consumed: false });
  });

  it("picks with a digit, Space, or Enter; Enter sends a multiple choice's picks", () => {
    expect(key("3")).toEqual({ pick: 2 });
    expect(key("4")).toEqual({ focus: null, consumed: false });
    expect(key(" ", { focused: 1 })).toEqual({ pick: 1 });
    expect(key("Enter", { focused: 1 })).toEqual({ pick: 1 });
    expect(key("Enter", { focused: 1, multiple: true })).toEqual({ pick: 1 });
    expect(key("Enter", { multiple: true, picked: 2 })).toEqual({ send: true });
  });
});
