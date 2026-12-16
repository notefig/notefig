/**
 * The caret through an agent widget (MET-322), as through the text around
 * it. A face marks its inputs as caret stops (`WIDGET_FIELD`), in the order
 * the page shows them:
 *
 * - ArrowDown at the end of the line above goes into the widget's first
 *   stop, ArrowUp at the start of the line below into its last. A widget
 *   with no stops (answered) is selected as a block instead, as ever.
 * - Inside, ArrowUp and ArrowDown go from stop to stop once the caret is at
 *   the edge of the one it is in (a text's start or end: a long one is
 *   walked first), and out of the widget past its first or last.
 * - Escape leaves a stop with the widget selected, the keys on it.
 * - Enter on the selected widget goes into its first stop.
 */
import { NodeSelection, Selection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { AGENT_WIDGET_NODE_NAME } from "./node";

/** Marks a caret stop in a face: a field, or the element around one. */
export const WIDGET_FIELD = "data-widget-field";

type Direction = "up" | "down";

/** A widget's caret stops, in the order the page shows them. */
export function widgetFields(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(`[${WIDGET_FIELD}]`)];
}

/** What in a stop takes the caret: itself when it can, else its picked
 *  option or its first input or button. */
function focusTarget(field: HTMLElement): HTMLElement | null {
  if (field.matches("input, textarea, button, [tabindex]")) return field;
  return field.querySelector<HTMLElement>('[aria-checked="true"], input, textarea, [contenteditable="true"], button');
}

/** Puts the caret in a stop: at its end when coming from below, its start
 *  from above. */
export function focusField(field: HTMLElement, atEnd: boolean): void {
  const target = focusTarget(field);
  target?.focus({ preventScroll: false });
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const at = atEnd ? target.value.length : 0;
    target.setSelectionRange(at, at);
  } else if (target?.isContentEditable) {
    // A rich field (markdown): its editor takes the caret from the page's.
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(!atEnd);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  }
}

/** Whether the caret is at the edge of what it is in, so an arrow leaves
 *  it: a text's start or end; anything else is all edge (a rich field's
 *  editor keeps the arrows that stay inside it to itself). */
function atEdge(target: HTMLElement, direction: Direction): boolean {
  if (target instanceof HTMLTextAreaElement) {
    const { selectionStart, selectionEnd, value } = target;
    return direction === "up" ? selectionEnd === 0 : selectionStart === value.length;
  }
  return true;
}

/** The caret out of the widget at `pos`, above or below it, back in the
 *  document. */
function leave(view: EditorView, pos: number, direction: Direction): void {
  const { doc } = view.state;
  const node = doc.nodeAt(pos);
  if (!node) return;
  const selection =
    direction === "up"
      ? Selection.near(doc.resolve(pos), -1)
      : Selection.near(doc.resolve(pos + node.nodeSize), 1);
  view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
  view.focus();
}

/** The widget selected as a block, the caret back in the editor. */
function selectWidget(view: EditorView, pos: number): void {
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  view.focus();
}

const ARROWS: Record<string, Direction> = { ArrowUp: "up", ArrowDown: "down" };

/** A key in one of the widget's stops: an arrow at its edge moves on, or
 *  out; Escape selects the widget. True when it was the caret's. */
export function moveFromField(
  event: KeyboardEvent,
  root: Element,
  view: EditorView,
  pos: number,
): boolean {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
  const target = event.target as HTMLElement;
  const field = target.closest<HTMLElement>(`[${WIDGET_FIELD}]`);
  if (!field || !root.contains(field)) return false;
  if (event.key === "Escape") {
    selectWidget(view, pos);
    return true;
  }
  const direction = ARROWS[event.key];
  if (!direction || !atEdge(target, direction)) return false;
  const fields = widgetFields(root);
  const next = fields[fields.indexOf(field) + (direction === "down" ? 1 : -1)];
  if (next) focusField(next, direction === "up");
  else leave(view, pos, direction);
  return true;
}

/** The agent widget an arrow at the caret's edge would go into: the block
 *  just below (down) or above (up) the caret's top-level block. */
function widgetBeside(state: EditorState, direction: Direction): number | null {
  const { $head } = state.selection;
  if ($head.depth < 1) return null;
  if (direction === "down") {
    const after = $head.after(1);
    return state.doc.nodeAt(after)?.type.name === AGENT_WIDGET_NODE_NAME ? after : null;
  }
  const before = $head.before(1);
  const node = state.doc.resolve(before).nodeBefore;
  return node?.type.name === AGENT_WIDGET_NODE_NAME ? before - node.nodeSize : null;
}

/** The stops of the widget at `pos`, read off its node view. */
function fieldsAt(view: EditorView, pos: number): HTMLElement[] {
  const dom = view.nodeDOM(pos);
  return dom instanceof HTMLElement ? widgetFields(dom) : [];
}

/** A key in the document going into a widget: an arrow from the line
 *  beside it, or Enter on it selected. True when it went in. */
export function enterWidget(view: EditorView, event: KeyboardEvent): boolean {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
  const { selection } = view.state;
  if (event.key === "Enter") {
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== AGENT_WIDGET_NODE_NAME) return false;
    const [first] = fieldsAt(view, selection.from);
    if (!first) return false;
    focusField(first, false);
    return true;
  }
  const direction = ARROWS[event.key];
  if (!direction || !selection.empty || !view.endOfTextblock(direction)) return false;
  const pos = widgetBeside(view.state, direction);
  if (pos === null) return false;
  const fields = fieldsAt(view, pos);
  const field = direction === "down" ? fields[0] : fields[fields.length - 1];
  if (!field) return false;
  focusField(field, direction === "up");
  return true;
}
