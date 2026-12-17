/**
 * Keyboard navigation across a document's widgets — prompt widgets and the
 * widgets agents place alike: jump to the next, previous, first or last
 * without leaving the keyboard.
 *
 * Bound globally but guarded by whether the focus is in the editor (its
 * text, or a field of a widget in it), so these only fire while a document
 * is active. An interaction widget (a prompt widget, an agent widget of a
 * kind this build has) with a visible draft lands the caret in it; one
 * whose draft is hidden (its round running) is selected as a node and
 * scrolled into view, as is an agent widget of a kind this build doesn't
 * have.
 */
import { useCallback, useEffect, useRef } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import type { Editor } from "@tiptap/core";
import {
  isAgentWidgetNode,
  isInteractionWidget,
  promptDraftRange,
  selectWidget,
} from "@notefig/widgets";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type Selection, TextSelection } from "@tiptap/pm/state";

type Direction = "next" | "prev" | "first" | "last";

/** A widget the keys jump to. */
const isNavigable = (node: PMNode) => isInteractionWidget(node) || isAgentWidgetNode(node);

/**
 * The position to use as the navigation reference: if the caret is inside
 * a widget (its draft, or a field of an agent widget's), the position
 * directly before that widget node. Otherwise the current selection
 * position. Using the widget's boundary (not the
 * caret's exact offset) lets "next" and "previous" both skip the widget we
 * are already typing in.
 */
function referencePos(editor: Editor): number {
  // The caret in a field of an agent widget: that widget is where it is.
  const field = document.activeElement?.closest("[data-agent-widget]");
  if (field && editor.view.dom.contains(field)) {
    const pos = widgetPosOf(editor, field);
    if (pos !== null) return pos;
  }
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if (isInteractionWidget($from.node(depth))) {
      return $from.before(depth);
    }
  }
  return editor.state.selection.from;
}

/** The position of the widget whose node view holds `element`. */
function widgetPosOf(editor: Editor, element: Element): number | null {
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (isNavigable(node) && editor.view.nodeDOM(pos)?.contains(element)) found = pos;
    return !isNavigable(node);
  });
  return found;
}

/** Every widget the keys jump between, in document order. */
function navigableWidgets(doc: PMNode): Array<{ pos: number; node: PMNode }> {
  const found: Array<{ pos: number; node: PMNode }> = [];
  doc.descendants((node, pos) => {
    if (!isNavigable(node)) return true;
    found.push({ pos, node });
    return false;
  });
  return found;
}

/**
 * Resolve which widget position to jump to, among every widget in document
 * order. Next/previous wrap around the document because the user asked to
 * move, not to be told there are no more widgets.
 */
function resolveTargetPos(editor: Editor, direction: Direction, from?: number): number | null {
  const widgets = navigableWidgets(editor.state.doc);
  if (widgets.length === 0) return null;

  switch (direction) {
    case "first":
      return widgets[0].pos;
    case "last":
      return widgets[widgets.length - 1].pos;
    case "next": {
      const ref = from ?? referencePos(editor);
      const next = widgets.find((w) => w.pos > ref);
      return next?.pos ?? widgets[0].pos;
    }
    case "prev": {
      const ref = from ?? referencePos(editor);
      for (let i = widgets.length - 1; i >= 0; i--) {
        if (widgets[i].pos < ref) return widgets[i].pos;
      }
      return widgets[widgets.length - 1].pos;
    }
    default:
      return null;
  }
}

/**
 * Move the selection and focus to the widget at `pos`. On an interaction
 * widget: when its draft is visible, the caret lands at the end of it
 * (matching the existing reveal behavior). When the draft is hidden, or
 * the widget has none (an agent widget of a kind this build doesn't have),
 * the widget node is selected so repeated navigation keeps working.
 */
function focusAndScrollToWidget(editor: Editor, pos: number): void {
  const node = editor.state.doc.nodeAt(pos);
  if (node && isNavigable(node)) focusPromptWidget(editor, pos, node);
}

function focusPromptWidget(editor: Editor, pos: number, node: PMNode): void {
  const blobId = node.attrs.blobId as string | null;
  const range = blobId ? promptDraftRange(editor.state.doc, blobId) : null;
  const widgetEl = editor.view.nodeDOM(pos);
  const draftEl =
    widgetEl instanceof HTMLElement
      ? widgetEl.querySelector<HTMLElement>("[data-prompt-draft]")
      : null;
  // Shown and taking typing: an agent widget whose session is gone shows
  // its draft closed.
  const draftVisible =
    draftEl && draftEl.getClientRects().length > 0 && draftEl.getAttribute("contenteditable") !== "false";

  let tr = editor.state.tr;
  let caretPos: number | null = null;
  if (range && draftVisible) {
    caretPos = range.to;
    tr = tr.setSelection(TextSelection.create(tr.doc, range.to));
  } else {
    tr = selectWidget(tr, pos);
  }
  // Not the transaction's `scrollIntoView`: its minimal scroll drops the
  // caret on a viewport edge and hides the card the input belongs to
  // (MET-286). The jump centers its landing point in the viewport instead —
  // after the selection and focus land, so the browser's own scroll for the
  // new caret can't undo it.
  editor.view.dispatch(tr);
  editor.view.focus();
  const target =
    draftVisible && draftEl
      ? draftEl
      : widgetEl instanceof HTMLElement
        ? widgetEl
        : null;
  if (target) centerScrollTarget(editor, target, caretPos);
}

/** The nearest ancestor that scrolls vertically — the document's scroller
 *  for anything inside the editor. */
function scrollParentOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * Center the jump's landing point in the scroll container's viewport: the
 * draft the caret moved into, or the widget card when the composer is
 * hidden. A draft taller than the viewport centers the caret's line
 * instead — centering the draft itself would leave the caret (at the
 * draft's end) below the fold.
 *
 * The widget card animates its height (AnimatedHeight's measured-height
 * transition), and a jump can land before that transition has even started
 * (the ResizeObserver → React → style pipeline runs a few frames behind the
 * edit) or while it is moving under the landing point. So the aim repeats
 * on the following frames while the landing point moves in document space,
 * and stops once it has held still past the transition's reach — re-aiming
 * only on layout change, so a scroll the user makes after landing is
 * theirs. A newer jump takes the watch over.
 */
let scrollWatch = 0;
const SCROLL_SETTLE_GRACE_MS = 350;
const SCROLL_WATCH_CAP_MS = 1000;
function centerScrollTarget(
  editor: Editor,
  target: HTMLElement,
  caretPos: number | null,
): void {
  const scroller = scrollParentOf(target);
  if (!scroller) return;

  /** Scroll the landing point to the viewport's middle. */
  const aim = (frame: DOMRect, mid: number): void => {
    const wanted = scroller.scrollTop + (mid - frame.top - frame.height / 2);
    scroller.scrollTop = Math.max(
      0,
      Math.min(wanted, scroller.scrollHeight - scroller.clientHeight),
    );
  };

  /** One frame: re-aim while the landing point moves in document space.
   *  True to keep watching. */
  const token = ++scrollWatch;
  const startedAt = performance.now();
  let lastMidDoc: number | null = null;
  const step = (): boolean => {
    if (
      token !== scrollWatch ||
      editor.isDestroyed ||
      !scroller.isConnected ||
      performance.now() - startedAt >= SCROLL_WATCH_CAP_MS
    ) {
      return false;
    }
    // A target with no boxes is gone for good — the widget was deleted or
    // its composer hid (a fresh rect would read zero and pull the scroll
    // upward every frame); the landing point no longer exists to track.
    if (target.getClientRects().length === 0) return false;
    const frame = scroller.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    let mid = (rect.top + rect.bottom) / 2;
    if (caretPos !== null && rect.height > frame.height) {
      try {
        const caret = editor.view.coordsAtPos(caretPos);
        mid = (caret.top + caret.bottom) / 2;
      } catch {
        // The caret no longer resolves to a point (the view moved
        // underneath): center the target as it is.
      }
    }
    const midDoc = mid + scroller.scrollTop;
    const moved = lastMidDoc === null || Math.abs(midDoc - lastMidDoc) >= 1;
    lastMidDoc = midDoc;
    if (!moved) {
      // Hold still — but the card's height transition may not have started
      // yet; only trust the stillness once it had its chance.
      return performance.now() - startedAt < SCROLL_SETTLE_GRACE_MS;
    }
    aim(frame, mid);
    return true;
  };

  step();
  const watch = () => {
    if (!step()) return;
    requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
}

/**
 * Navigate the document's widgets. Returns where the widget moved to is,
 * or null when there was none.
 */
export function navigateToPromptWidget(
  editor: Editor,
  direction: Direction,
  /** Where to count from, when not where the caret is now. */
  from?: number,
): number | null {
  const targetPos = resolveTargetPos(editor, direction, from);
  if (targetPos === null) return null;
  focusAndScrollToWidget(editor, targetPos);
  return targetPos;
}

/**
 * Register the widget navigation hotkeys on the document. They only act when
 * this editor instance currently has focus, so each open document responds
 * only for its own caret.
 *
 * - Alt+ArrowDown  -> next widget
 * - Alt+ArrowUp    -> previous widget
 * - Mod+Shift+ArrowDown -> last widget
 * - Mod+Shift+ArrowUp   -> first widget
 *
 * Next and previous are on ⌥, as a block's controls are, so ⌘↑/↓ stay the
 * document's start and end. Either ⌥: dictation backs off a hold that
 * another key joins.
 */
export function usePromptWidgetNavigation(editor: Editor): void {
  // Where the caret was as ⌥↑/↓ went down, before anything handled it: the
  // editor's own arrow handling runs first and may already have moved it
  // up or down onto the next widget as a block, which counted from would
  // be skipped.
  const pressedAt = useRef<number | null>(null);
  // The widget the last jump went to, while the selection it left is
  // unchanged: an agent widget's fields take the caret a frame later, and
  // a key repeating before then counts from the widget, not from beside it.
  const landed = useRef<{ pos: number; selection: Selection } | null>(null);
  useEffect(() => {
    const record = (event: KeyboardEvent) => {
      const jump =
        event.altKey && !event.isComposing && (event.key === "ArrowUp" || event.key === "ArrowDown");
      // A field holding the caret says where it is itself.
      const inField = document.activeElement?.closest("[data-agent-widget]");
      const at = !inField && landed.current?.selection === editor.state.selection ? landed.current.pos : null;
      pressedAt.current =
        jump && editor.view.dom.contains(document.activeElement) ? (at ?? referencePos(editor)) : null;
    };
    window.addEventListener("keydown", record, true);
    return () => window.removeEventListener("keydown", record, true);
  }, [editor]);

  const navigate = useCallback(
    (direction: Direction) => () => {
      // The editor's text, or a field of a widget in it.
      if (!editor.view.dom.contains(document.activeElement)) return;
      const from = pressedAt.current ?? undefined;
      pressedAt.current = null;
      const pos = navigateToPromptWidget(editor, direction, from);
      landed.current = pos === null ? null : { pos, selection: editor.state.selection };
    },
    [editor],
  );

  // In the editor, which is editable: an ⌥ hotkey is ignored there unless
  // told otherwise.
  const inEditor = { ignoreInputs: false };
  useHotkey({ key: "ArrowDown", alt: true }, navigate("next"), inEditor);
  useHotkey({ key: "ArrowUp", alt: true }, navigate("prev"), inEditor);
  useHotkey({ key: "ArrowDown", mod: true, shift: true }, navigate("last"));
  useHotkey({ key: "ArrowUp", mod: true, shift: true }, navigate("first"));
}
