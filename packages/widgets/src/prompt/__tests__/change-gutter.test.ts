/**
 * The change gutter (MET-327): every session's bars, each in its session's
 * color, the pinned session's marked; a bar names its session and is a way
 * into its review.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { PROMPT_CHANGE_META, createPromptReview } from "../change-store";
import { promptChangeTrackingPlugin } from "../change-tracking";
import { promptChangeGutterPlugin, type PromptChangeMark } from "../change-gutter";
import type { PromptWidgetsApi, SessionFacts } from "../widgets-service";
import { testReviewRanges } from "../../testing/test-prompts";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*", toDOM: () => ["p", 0] },
    text: {},
  },
});
const DOC_PATH = "/ws/notes.md";

/** The slice of the service the gutter reads: pins and sessions. */
function fakePrompts(sessions: Record<string, SessionFacts>) {
  let pinned: string | null = null;
  const listeners = new Set<() => void>();
  const prompts = {
    pinned: () => pinned,
    subscribePins: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sessions: { get: (taskId: string) => sessions[taskId], subscribe: () => () => {} },
  } as unknown as PromptWidgetsApi;
  return {
    prompts,
    pin(taskId: string | null) {
      pinned = taskId;
      for (const listener of [...listeners]) listener();
    },
  };
}

let view: EditorView;
let fake: ReturnType<typeof fakePrompts>;
let onPick: ReturnType<typeof vi.fn<(view: EditorView, mark: PromptChangeMark) => void>>;

beforeEach(() => {
  const review = createPromptReview(testReviewRanges());
  fake = fakePrompts({
    task_a: { title: "Fix intro", harnessId: "claude", colorSlot: 2 },
    task_b: { title: "Tidy", harnessId: "claude", colorSlot: 4 },
  });
  onPick = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  view = new EditorView(host, {
    state: EditorState.create({
      doc: schema.node("doc", null, [
        schema.node("paragraph", null, schema.text("hello world")),
        schema.node("paragraph", null, schema.text("second")),
      ]),
      plugins: [
        promptChangeTrackingPlugin(DOC_PATH, review),
        promptChangeGutterPlugin(DOC_PATH, fake.prompts, onPick),
      ],
    }),
  });
  view.dispatch(view.state.tr.insertText("big ", 7).setMeta(PROMPT_CHANGE_META, { taskId: "task_a" }));
  view.dispatch(view.state.tr.insertText("2", 18).setMeta(PROMPT_CHANGE_META, { taskId: "task_b" }));
});

afterEach(() => {
  view.destroy();
  document.body.replaceChildren();
});

const bars = () => [...document.querySelectorAll<HTMLElement>("[data-prompt-change-mark]")];

describe("the change gutter", () => {
  it("draws every session's bars, each in its session's color and named by it", () => {
    expect(
      bars().map((bar) => [
        bar.dataset.promptChangeMark,
        bar.style.getPropertyValue("--prompt-change"),
        bar.textContent,
      ]),
    ).toEqual([
      ["task_a", "hsl(var(--session-3))", "Fix intro"],
      ["task_b", "hsl(var(--session-5))", "Tidy"],
    ]);
  });

  it("marks the pinned session's bars, and follows the pin", () => {
    expect(bars().filter((bar) => "pinned" in bar.dataset)).toEqual([]);
    fake.pin("task_b");
    expect(bars().filter((bar) => "pinned" in bar.dataset).map((bar) => bar.dataset.promptChangeMark)).toEqual([
      "task_b",
    ]);
  });

  it("hands a pressed bar's mark to onPick", () => {
    const bar = bars()[1];
    bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(onPick).toHaveBeenCalledWith(view, { pos: Number(bar.dataset.pos), taskId: "task_b" });
  });
});
