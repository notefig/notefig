/**
 * The change gutter: the bars of the one session under review, in its
 * color; a bar names its session and hands its mark to `onPick`.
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

/** The slice of the service the gutter reads: the review and sessions. */
function fakePrompts(sessions: Record<string, SessionFacts>) {
  const review = createPromptReview(testReviewRanges());
  const prompts = {
    review,
    sessions: { get: (taskId: string) => sessions[taskId], subscribe: () => () => {} },
  } as unknown as PromptWidgetsApi;
  return { prompts, review };
}

let view: EditorView;
let fake: ReturnType<typeof fakePrompts>;
let onPick: ReturnType<typeof vi.fn<(view: EditorView, mark: PromptChangeMark) => void>>;

beforeEach(() => {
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
        promptChangeTrackingPlugin(DOC_PATH, fake.review),
        promptChangeGutterPlugin(fake.prompts, onPick),
      ],
    }),
  });
  view.dispatch(view.state.tr.insertText("big ", 7).setMeta(PROMPT_CHANGE_META, { taskId: "task_a", turnId: "trn_a" }));
  view.dispatch(view.state.tr.insertText("2", 18).setMeta(PROMPT_CHANGE_META, { taskId: "task_b", turnId: "trn_b" }));
});

afterEach(() => {
  view.destroy();
  document.body.replaceChildren();
});

const bars = () => [...document.querySelectorAll<HTMLElement>("[data-prompt-change-mark]")];

describe("the change gutter", () => {
  it("draws only the reviewed session's bars, in its color and named by it", () => {
    expect(bars()).toEqual([]);
    fake.review.setReviewing("task_a");
    expect(
      bars().map((bar) => [
        bar.dataset.promptChangeMark,
        bar.style.getPropertyValue("--prompt-change"),
        bar.textContent,
      ]),
    ).toEqual([["task_a", "hsl(var(--session-3))", "Fix intro"]]);
    fake.review.setReviewing("task_b");
    expect(bars().map((bar) => bar.dataset.promptChangeMark)).toEqual(["task_b"]);
    fake.review.setReviewing(null);
    expect(bars()).toEqual([]);
  });

  it("hands a pressed bar's mark to onPick", () => {
    fake.review.setReviewing("task_b");
    const bar = bars()[0];
    bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(onPick).toHaveBeenCalledWith(view, { pos: Number(bar.dataset.pos), taskId: "task_b" });
  });
});
