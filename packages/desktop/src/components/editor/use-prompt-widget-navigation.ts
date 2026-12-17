/**
 * Keyboard navigation across a document's widgets — prompt widgets and the
 * widgets agents place alike: jump to the next, previous, first or last
 * without leaving the keyboard.
 *
 * Bound globally but guarded by whether the focus is in the editor (its
 * text, or a field of a widget in it), so these only fire while a document
 * is active. A prompt widget with a visible composer lands the caret in its
 * draft; a running/completed one (the composer is hidden) is selected as a
 * node and scrolled into view. An agent widget takes the caret into its
 * fields, from the end it is reached from, as the plain arrows do.
 */
import { useCallback, useEffect, useRef } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import type { Editor } from "@tiptap/core";
import {
  enterAgentWidgetReply,
  isAgentWidgetNode,
  PROMPT_NODE_NAME,
  promptDraftRange,
  selectWidget,
} from "@notefig/widgets";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";

type Direction = "next" | "prev" | "first" | "last";

/**
 * The position to use as the navigation reference: if the caret is inside
 * a prompt widget, the position directly before that widget node. Otherwise
 * the current selection position. Using the widget's boundary (not the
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
    if ($from.node(depth).type.name === PROMPT_NODE_NAME) {
      return $from.before(depth);
    }
  }
  return editor.state.selection.from;
}

/** The position of the agent widget whose node view holds `element`. */
function widgetPosOf(editor: Editor, element: Element): number | null {
  let found: number | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (isAgentWidgetNode(node) && editor.view.nodeDOM(pos)?.contains(element)) found = pos;
    return !isAgentWidgetNode(node) && node.type.name !== PROMPT_NODE_NAME;
  });
  return found;
}

/** Every widget the keys jump between, in document order. */
function navigableWidgets(doc: PMNode): Array<{ pos: number; node: PMNode }> {
  const found: Array<{ pos: number; node: PMNode }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== PROMPT_NODE_NAME && !isAgentWidgetNode(node)) return true;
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
 * Move the selection and focus to the widget at `pos`. On a prompt widget:
 * when the
 * widget's composer is visible, the caret lands at the end of its draft
 * (matching the existing reveal behavior). When the composer is hidden, the
 * widget node is selected so repeated navigation keeps working.
 */
function focusAndScrollToWidget(editor: Editor, pos: number, direction: Direction): void {
  const node = editor.state.doc.nodeAt(pos);
  if (node && isAgentWidgetNode(node)) enterAgentWidget(editor, pos, direction);
  else if (node?.type.name === PROMPT_NODE_NAME) focusPromptWidget(editor, pos, node);
}

function focusPromptWidget(editor: Editor, pos: number, node: PMNode): void {
  const blobId = node.attrs.blobId as string | null;
  const range = blobId ? promptDraftRange(editor.state.doc, blobId) : null;
  const widgetEl = editor.view.nodeDOM(pos);
  const draftEl =
    widgetEl instanceof HTMLElement
      ? widgetEl.querySelector<HTMLElement>("[data-prompt-draft]")
      : null;
  const draftVisible = draftEl && draftEl.getClientRects().length > 0;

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
  focusAndScrollToWidget(editor, targetPos, direction);
  return targetPos;
}

/** Onto an agent widget: into its reply row, as onto a prompt widget's
 *  draft; with the row hidden (a reply running), into its fields from the
 *  end it is reached from; with no field (its session gone), selected as
 *  a block. */
function enterAgentWidget(editor: Editor, pos: number, direction: Direction): void {
  const from = direction === "prev" || direction === "last" ? "up" : "down";
  const { doc } = editor.state;
  const node = doc.nodeAt(pos)!;
  // The document's selection beside it, not on it (a widget typed into
  // isn't tinted as selected), unless it has no field to go into.
  const beside = Selection.findFrom(doc.resolve(pos), -1, true) ?? Selection.findFrom(doc.resolve(pos + node.nodeSize), 1, true);
  editor.view.dispatch(editor.state.tr.setSelection(beside ?? NodeSelection.create(doc, pos)));
  editor.view.focus();
  const dom = editor.view.nodeDOM(pos);
  if (dom instanceof HTMLElement) centerScrollTarget(editor, dom, null);
  // Into a field once the key's handling is over: entered during it, the
  // focus was often back on the editor's text by the time the key ended.
  requestAnimationFrame(() => {
    if (editor.isDestroyed || editor.state.doc.nodeAt(pos) !== node) return;
    if (!enterAgentWidgetReply(editor.view, pos, from)) {
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    }
  });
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
