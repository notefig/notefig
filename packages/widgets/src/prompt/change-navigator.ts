/**
 * A session's way through its changes in this document. There is no review
 * mode: stepping is all a review is. ⌥⇧↓ / ⌥⇧↑ (the seat plugin binds them
 * for the pinned session) take the caret to the next or previous changed
 * block after or before it, bring it into view the way a widget jump does,
 * and pulse its bar. The heading row shows which change the caret is in —
 * so the keys, a click on a bar and plain caret moves all read the same —
 * and ✓ clears the session's changes here: the user has seen them.
 *
 * Reads the same marks the gutter draws (`sessionMarks`), so the count and
 * the bars can never disagree.
 */
import { useCallback, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { PromptReview } from "./change-store";
import { clearPromptChangesTr } from "./change-tracking";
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
  /** Changed blocks in this document. */
  count: number;
  /** 0-based: the changed block the caret is in, null when it is in none. */
  index: number | null;
  /** The next change after the caret. */
  next(): void;
  /** Done reviewing: the session's changes here are cleared. */
  clear(): void;
};

export function usePromptChangeNavigation({
  review,
  editor,
  taskId,
  onStep,
}: {
  review: PromptReview;
  editor: Editor;
  /** The widget's session, whose changes it steps through. */
  taskId: string | null;
  /** A step is talking to the session: the widget pins it. */
  onStep(): void;
}): PromptChangeNavigation {
  // Re-read when the changes move and when the caret does; React renders
  // only when the count or the caret's change differ.
  const subscribe = useCallback(
    (listener: () => void) => {
      const stop = review.subscribe(listener);
      editor.on("selectionUpdate", listener);
      return () => {
        stop();
        editor.off("selectionUpdate", listener);
      };
    },
    [review, editor],
  );
  const snapshot = useSyncExternalStore(subscribe, () => {
    if (taskId === null || editor.isDestroyed) return "0:";
    const marks = sessionMarks(editor.state, taskId);
    return marks.length === 0 ? "0:" : `${marks.length}:${markAtCaret(editor.state, marks) ?? ""}`;
  });
  const [count, at] = snapshot.split(":");

  // From the button the caret may be anywhere (in the card, often): on from
  // the change it is in, else from the first; past the last, round again.
  const next = useCallback(() => {
    if (taskId === null || editor.isDestroyed) return;
    const marks = sessionMarks(editor.state, taskId);
    if (marks.length === 0) return;
    const at = markAtCaret(editor.state, marks);
    goTo(editor.view, marks[at === null ? 0 : (at + 1) % marks.length]);
    onStep();
  }, [editor, taskId, onStep]);

  const clear = useCallback(() => {
    if (taskId !== null && !editor.isDestroyed) {
      editor.view.dispatch(clearPromptChangesTr(editor.state, taskId));
    }
  }, [editor, taskId]);

  return { count: Number(count), index: at === "" ? null : Number(at), next, clear };
}
