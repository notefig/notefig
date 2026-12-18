/**
 * The caret through an agent widget's fields (MET-322), as through the
 * text around it. A face marks its inputs as caret stops (`WIDGET_FIELD`),
 * in the order the page shows them; the widget's reply draft, under them,
 * is document text, and the caret's way into and out of the widget is the
 * interaction widget's (../prompt/node-view.tsx), as for a prompt widget:
 *
 * - An arrow from above goes into its draft and on into its first stop
 *   (the kind takes `ENTERED_FROM_ABOVE`); from below, into its draft. A
 *   jump onto it (⌥↑/⌥↓) lands in its draft.
 * - Inside, ArrowUp and ArrowDown go from stop to stop once the caret is at
 *   the edge of the one it is in (a text's start or end: a long one is
 *   walked first). Past the last, down into the draft; past the first, up
 *   out of the widget. ArrowUp at the draft's start goes into the last
 *   stop.
 * - ArrowLeft and ArrowRight go from item to item in a stop of several
 *   (`WIDGET_ITEM`: a tag, its input, a scale's step, an answer), out of a
 *   text input only from its edge.
 * - Escape leaves a stop with the widget selected, the keys on it; Enter
 *   on it, or typing, goes into its draft.
 */
import { Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { isInteractionWidget } from "../prompt/node";
import { selectWidget } from "../prompt/interactions";

/** Marks a caret stop in a face: a field, or the element around one. */
export const WIDGET_FIELD = "data-widget-field";
/** Marks one of several items in a stop, reached by ArrowLeft/Right. */
export const WIDGET_ITEM = "data-widget-item";
/** Marks the item of a stop the caret lands on coming into it. */
export const WIDGET_ENTRY = "data-widget-entry";

export type Direction = "up" | "down";

/** A widget's caret stops, in the order the page shows them. */
export function widgetFields(root: Element): HTMLElement[] {
  // Only those that can take the caret now: a disabled one (its session
  // gone) is passed over, so the arrows never stop on it.
  return [...root.querySelectorAll<HTMLElement>(`[${WIDGET_FIELD}]`)].filter((field) => {
    const target = focusTarget(field);
    return target !== null && !target.matches(":disabled");
  });
}

/** What in a stop takes the caret: itself when it can, else the item it
 *  names as its entry, its picked option, or its first input or button. */
function focusTarget(field: HTMLElement): HTMLElement | null {
  if (field.matches("input, textarea, button, [tabindex]")) return field;
  return (
    field.querySelector<HTMLElement>(`[${WIDGET_ENTRY}]`) ??
    field.querySelector<HTMLElement>('[aria-checked="true"]') ??
    field.querySelector<HTMLElement>('input, textarea, [contenteditable="true"], button')
  );
}

/** Puts the caret in a stop: at its end when coming from below, its start
 *  from above. */
export function focusField(field: HTMLElement, atEnd: boolean): void {
  focusAt(focusTarget(field), atEnd);
}

/** Focuses an element, the caret at a text's end or start. */
function focusAt(target: HTMLElement | null, atEnd: boolean): void {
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
  if (target instanceof HTMLTextAreaElement) return atTextEdge(target, direction === "up" ? -1 : 1);
  return true;
}

/** Whether a text input's caret is at its start (-1) or end (1). */
function atTextEdge(target: HTMLElement, step: -1 | 1): boolean {
  if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) return true;
  const { selectionStart, selectionEnd, value } = target;
  return step < 0 ? selectionEnd === 0 : selectionStart === value.length;
}

/** Whether a key belongs to an input method's composition. */
export function composing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

const ACROSS: Record<string, -1 | 1> = { ArrowLeft: -1, ArrowRight: 1 };

/** ArrowLeft/Right among a stop's items: on to the next, or out of a text
 *  input at its edge. True when it was the caret's. */
function moveAcross(field: HTMLElement, target: HTMLElement, step: -1 | 1): boolean {
  const items = [...field.querySelectorAll<HTMLElement>(`[${WIDGET_ITEM}]`)];
  const at = items.findIndex((item) => item === target || item.contains(target));
  if (at < 0 || !atTextEdge(target, step)) return false;
  const next = items[at + step];
  // Past the first or last item, it stays where it is.
  focusAt(next ?? null, step < 0);
  return true;
}

/** The caret past the widget's fields at `pos`: down into its draft (at
 *  its start) while the draft takes typing, else on below the widget; up
 *  out of it, back in the document. */
function leave(view: EditorView, pos: number, direction: Direction): void {
  const { doc } = view.state;
  const node = doc.nodeAt(pos);
  if (!node) return;
  if (direction === "down" && enterDraft(view, pos)) return;
  const selection =
    direction === "up"
      ? Selection.near(doc.resolve(pos), -1)
      : Selection.near(doc.resolve(pos + node.nodeSize), 1);
  // Nothing that way (the document's edge): the caret stays in the field.
  if (selection.from >= pos && selection.to <= pos + node.nodeSize) return;
  view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
  view.focus();
}

/** The caret at the start of the draft of the widget at `pos`, when its
 *  draft row takes typing (a running reply hides it, a session gone
 *  closes it). */
function enterDraft(view: EditorView, pos: number): boolean {
  const dom = view.nodeDOM(pos);
  const row = dom instanceof HTMLElement ? dom.querySelector("[data-prompt-draft]") : null;
  if (!row || row.getClientRects().length === 0 || row.getAttribute("contenteditable") === "false") return false;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 2)).scrollIntoView());
  view.focus();
  return true;
}

/** The widget selected as a block, the keys on it, the caret back in the
 *  editor. */
function selectBlock(view: EditorView, pos: number): void {
  view.dispatch(selectWidget(view.state.tr, pos));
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
  // An input method's own keys: picking a candidate, cancelling it.
  if (composing(event)) return false;
  const target = event.target as HTMLElement;
  const field = target.closest<HTMLElement>(`[${WIDGET_FIELD}]`);
  if (!field || !root.contains(field)) return false;
  if (event.key === "Escape") {
    selectBlock(view, pos);
    return true;
  }
  const step = ACROSS[event.key];
  if (step) return moveAcross(field, target, step);
  const direction = ARROWS[event.key];
  if (!direction || !atEdge(target, direction)) return false;
  const fields = widgetFields(root);
  const next = fields[fields.indexOf(field) + (direction === "down" ? 1 : -1)];
  if (next) focusField(next, direction === "up");
  else leave(view, pos, direction);
  return true;
}

/** The stops of the widget at `pos`, read off its node view. */
function fieldsAt(view: EditorView, pos: number): HTMLElement[] {
  const dom = view.nodeDOM(pos);
  return dom instanceof HTMLElement ? widgetFields(dom) : [];
}

/** Into the fields of the agent widget at `pos`, arriving from above
 *  (down: its first) or below (up: its last). False when it has none. */
export function enterFields(view: EditorView, pos: number, direction: Direction): boolean {
  if (!isInteractionWidget(view.state.doc.nodeAt(pos))) return false;
  const fields = fieldsAt(view, pos);
  const field = direction === "down" ? fields[0] : fields[fields.length - 1];
  if (!field) return false;
  focusField(field, direction === "up");
  return true;
}
