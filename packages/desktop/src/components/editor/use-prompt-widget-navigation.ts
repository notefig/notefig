/**
 * Keyboard navigation across a document's widgets — prompt widgets and the
 * widgets agents place alike: jump to the next, previous, first or last
 * without leaving the keyboard.
 *
 * Bound globally but guarded by whether the focus is in the editor (its
 * text, or a field of a widget in it), so these only fire while a document
 * is active. An interaction widget (a prompt widget, an agent widget of a
 * kind this build has) with a visible draft lands the caret in it; one
 * whose draft is hidden (its round running) is selected as a node, as is
 * an agent widget of a kind this build doesn't have. The page scrolls to it
 * as for a minimap dot (`jumpToWidget`).
 */
import { useCallback, useEffect, useRef } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import type { Editor } from "@tiptap/core";
import {
  isAgentWidgetNode,
  isInteractionWidget,
  jumpToWidget,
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
function focusWidget(editor: Editor, pos: number): void {
  const blobId = editor.state.doc.nodeAt(pos)?.attrs.blobId as string | null;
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

  const { tr } = editor.state;
  // Without the transaction's `scrollIntoView`: its minimal scroll drops
  // the caret on a viewport edge and hides the card the input belongs to
  // (MET-286). `jumpToWidget` scrolls.
  editor.view.dispatch(
    range && draftVisible
      ? tr.setSelection(TextSelection.create(tr.doc, range.to))
      : selectWidget(tr, pos),
  );
  editor.view.focus();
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
  jumpToWidget(editor.view, targetPos, () => focusWidget(editor, targetPos));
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
