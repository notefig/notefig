/**
 * The caret through an agent widget (MET-322), as through the text around
 * it. A face marks its inputs as caret stops (`WIDGET_FIELD`), in the order
 * the page shows them:
 *
 * - An arrow that brings the caret onto the widget, from the line beside
 *   it, a prompt widget's draft or another widget, goes into its first
 *   stop (down) or last (up), never onto the widget as a block or a gap
 *   beside it (./interactions.ts). A widget with no stops (its session
 *   gone) is selected as a block instead.
 * - Inside, ArrowUp and ArrowDown go from stop to stop once the caret is at
 *   the edge of the one it is in (a text's start or end: a long one is
 *   walked first), and out of the widget past its first or last.
 * - ArrowLeft and ArrowRight go from item to item in a stop of several
 *   (`WIDGET_ITEM`: a tag, its input, a scale's step, an answer), out of a
 *   text input only from its edge.
 * - Escape leaves a stop with the widget selected, the keys on it.
 * - Enter on the selected widget goes into its first stop.
 * - A jump onto the widget (⌥↑/⌥↓, ⌘⇧↑/↓) goes into its reply row, as a
 *   jump onto a prompt widget goes into its draft.
 */
import { NodeSelection, Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { isAgentWidgetNode } from "./node";

/** Marks a caret stop in a face: a field, or the element around one. */
export const WIDGET_FIELD = "data-widget-field";
/** Marks one of several items in a stop, reached by ArrowLeft/Right. */
export const WIDGET_ITEM = "data-widget-item";
/** Marks the widget's reply row, where typing on the selected widget goes. */
export const WIDGET_REPLY = "data-agent-widget-reply";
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
  // Nothing that way (the document's edge): the caret stays in the field.
  if (selection instanceof NodeSelection && selection.from === pos) return;
  // Another widget: into its fields, as from any line.
  if (selection instanceof NodeSelection && enterFields(view, selection.from, direction)) return;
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
  // An input method's own keys: picking a candidate, cancelling it.
  if (composing(event)) return false;
  const target = event.target as HTMLElement;
  const field = target.closest<HTMLElement>(`[${WIDGET_FIELD}]`);
  if (!field || !root.contains(field)) return false;
  if (event.key === "Escape") {
    selectWidget(view, pos);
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
  if (!isAgentWidgetNode(view.state.doc.nodeAt(pos))) return false;
  const fields = fieldsAt(view, pos);
  const field = direction === "down" ? fields[0] : fields[fields.length - 1];
  if (!field) return false;
  focusField(field, direction === "up");
  return true;
}

/** The widget's reply row, when it has one that takes the caret now. */
function replyAt(view: EditorView, pos: number): HTMLElement | undefined {
  return fieldsAt(view, pos).find((field) => field.matches(`[${WIDGET_REPLY}]`));
}

/** Into the reply row of the agent widget at `pos`, the caret at its end,
 *  as a jump onto it lands; else (the row hidden while a reply runs) into
 *  its fields from `direction`'s side. False when it has neither. */
export function enterReply(view: EditorView, pos: number, direction: Direction): boolean {
  if (!isAgentWidgetNode(view.state.doc.nodeAt(pos))) return false;
  const reply = replyAt(view, pos);
  if (!reply) return enterFields(view, pos, direction);
  focusField(reply, true);
  return true;
}

/** A character typed with the widget selected as a block: into its reply
 *  row (at its end), where the character lands, as typing on a selected
 *  prompt widget goes into its draft, never over the widget. Consumed
 *  when the widget has no reply row now (its reply running). */
export function typeIntoWidget(view: EditorView, event: KeyboardEvent, nodeName: string): boolean {
  if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || composing(event)) return false;
  const { selection } = view.state;
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== nodeName) return false;
  const reply = replyAt(view, selection.from);
  if (!reply) return true;
  focusField(reply, true);
  // Not consumed: the key goes on to the field it now has the focus.
  return false;
}

/** Enter on the selected widget: into its first field, the document's
 *  selection off it (so the widget isn't tinted while typed into). True
 *  when it went in. */
export function enterWidget(view: EditorView, event: KeyboardEvent, nodeName: string): boolean {
  if (event.key !== "Enter" || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
  const { selection, doc } = view.state;
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== nodeName) return false;
  if (fieldsAt(view, selection.from).length === 0) return false;
  const text =
    Selection.findFrom(doc.resolve(selection.from), -1, true) ?? Selection.findFrom(doc.resolve(selection.to), 1, true);
  if (text) view.dispatch(view.state.tr.setSelection(text));
  return enterFields(view, selection.from, "down");
}
