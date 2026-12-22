/**
 * A session's changes, from its widget. They are shown one session at a
 * time: the widget's chip for this document turns its session's on and off
 * (`toggleReview`), and a chip for another document opens it with them on
 * (`showChanges`). ⌥⇧↓ / ⌥⇧↑ (the seat plugin binds them) take the caret
 * to the shown session's next or previous changed block — the pinned
 * session's when none is shown, which shows it — bring it into view the
 * way a widget jump does, and pulse its bar.
 *
 * Reads the same marks the gutter draws (`sessionMarks`), so the count and
 * the bars can never disagree.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { PromptReview } from "./change-store";
import { sessionColor } from "./session-color";
import { revealPromptChange, sessionMarks, type PromptChangeMark } from "./change-gutter";

/** Which of `marks` the caret is in, or null. */
function markAtCaret(state: EditorState, marks: PromptChangeMark[]): number | null {
  const { from } = state.selection;
  const index = marks.findIndex((mark) => {
    const size = state.doc.nodeAt(mark.pos)?.nodeSize ?? 0;
    return from > mark.pos && from < mark.pos + size;
  });
  return index === -1 ? null : index;
}

/**
 * Take the caret to the session's next (1) or previous (-1) changed block
 * from where it is, and reveal it. False when there is none that way.
 */
export function stepPromptChange(view: EditorView, taskId: string, direction: 1 | -1): boolean {
  const { state } = view;
  const marks = sessionMarks(state, taskId);
  const { from } = state.selection;
  const at = markAtCaret(state, marks);
  const target =
    direction === 1
      ? marks.find((mark, i) => (at === null ? mark.pos >= from : i > at))
      : [...marks].reverse().find((mark, i) => (at === null ? mark.pos < from : marks.length - 1 - i < at));
  if (!target) return false;
  goTo(view, target);
  return true;
}

function goTo(view: EditorView, mark: PromptChangeMark): void {
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(mark.pos + 1))));
  revealPromptChange(view, mark);
}

export type PromptChangeNavigation = {
  /** The session's changed spans, per document. */
  counts: ReadonlyMap<string, number>;
  /** Whether the session's changes are the ones shown. */
  reviewing: boolean;
  /** The session's color — its gutter bars'. */
  color: string;
  toggleReview(): void;
  /** Show the session's changes (idempotent). */
  showChanges(): void;
};

export function usePromptChangeNavigation(
  review: PromptReview,
  /** The widget's session, whose changes these are. */
  taskId: string | null,
  /** The color slot of that session, off its task. */
  colorSlot: number | undefined,
): PromptChangeNavigation {
  // A string snapshot, so useSyncExternalStore compares by value — a fresh
  // Map per read would re-render forever.
  const key = useSyncExternalStore(review.subscribe, () =>
    taskId === null ? "[]" : JSON.stringify([...review.counts(taskId)]),
  );
  const counts = useMemo(() => new Map(JSON.parse(key) as Array<[string, number]>), [key]);
  const reviewing = useSyncExternalStore(
    review.subscribe,
    () => taskId !== null && review.reviewing() === taskId,
  );
  const toggleReview = useCallback(
    () => review.setReviewing(review.reviewing() === taskId ? null : taskId),
    [review, taskId],
  );
  const showChanges = useCallback(() => review.setReviewing(taskId), [review, taskId]);
  return { counts, reviewing, color: sessionColor(colorSlot), toggleReview, showChanges };
}
