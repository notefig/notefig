/**
 * The keys on an agent widget (MET-322), as on a prompt widget and a drawn
 * block (../block-controls): the caret selects the widget as one block
 * (the arrows, Backspace beside it), and while it is selected it wears the
 * selection's tint and the keys are on it. ⌥ with a digit then runs one of
 * its controls (Reset, Remove, Decline, Accept, a permission's option
 * with ⌥⇧) — consumed either way, so ⌥ never types over the block — and
 * now and then, as the keys come onto it, its keycaps flash up. The caret
 * goes into its fields and through them by the arrows (./caret.ts).
 *
 * An arrow never leaves the caret on the widget or beside it: whatever
 * moved it there (the editor's own vertical motion, a prompt widget's draft
 * letting go, the gap cursor's arrows), it goes on into the widget's
 * fields, or, a gap cursor against the widget, to the nearest text the way
 * it was going, as a prompt widget's gap is carried.
 */
import { NodeSelection, Plugin, Selection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  CONTROL_SCOPE,
  controlChordOf,
  controlKeysAttributes,
  flashControls,
  runBlockControl,
} from "../block-controls/controls";
import { enterFields, enterWidget, typeIntoWidget, WIDGET_FIELD, type Direction } from "./caret";
import { isAgentWidgetNode } from "./node";

/** Where the selected widget of `nodeName` is, if one is. */
function selectedWidget(state: EditorState, nodeName: string): number | null {
  const { selection } = state;
  return selection instanceof NodeSelection && selection.node.type.name === nodeName ? selection.from : null;
}

/** The controls' scope inside the widget at `pos`. */
function scopeAt(view: EditorView, pos: number): Element | null {
  const dom = view.nodeDOM(pos) as HTMLElement | null;
  return dom?.querySelector(`[${CONTROL_SCOPE}]`) ?? null;
}

type IsWidget = (node: { type: { name: string } } | null | undefined) => boolean;

type Arrival = { enter: number; direction: Direction } | { carry: Transaction | null };

/** An arrow that just landed the selection on a widget, or in a gap beside
 *  one: the widget to go into (its fields, from `direction`), or the text
 *  to carry a gap to. Null when the selection is none of the widget's. */
function arrivalAt(
  oldState: EditorState,
  state: EditorState,
  direction: Direction | null,
  isWidget: IsWidget,
): Arrival | null {
  const { selection } = state;
  if (selection.eq(oldState.selection)) return null;
  if (selection instanceof GapCursor) return gapArrival(oldState, state, selection, direction, isWidget);
  if (direction && selection instanceof NodeSelection && isWidget(selection.node)) {
    return { enter: selection.from, direction };
  }
  return null;
}

/** A gap cursor beside a widget: into the widget when the arrow was going
 *  its way, else on to the nearest text that way (or back where it was). */
function gapArrival(
  oldState: EditorState,
  state: EditorState,
  gap: GapCursor,
  direction: Direction | null,
  isWidget: IsWidget,
): Arrival | null {
  const { $from } = gap;
  const forward = direction ? direction === "down" : $from.pos >= oldState.selection.from;
  const ahead = forward ? $from.nodeAfter : $from.nodeBefore;
  const behind = forward ? $from.nodeBefore : $from.nodeAfter;
  // Any kind's widget ahead is gone into, by its own kind's keys: carried
  // past by another's, it would be skipped.
  if (direction && isAgentWidgetNode(ahead)) {
    return isWidget(ahead) ? { enter: forward ? $from.pos : $from.pos - ahead!.nodeSize, direction } : null;
  }
  // Else carried on, by the keys of the widget it leaves.
  if (!isWidget(behind) && !(isWidget(ahead) && !direction)) return null;
  return { carry: carryGap(oldState, state, gap, forward) };
}

/** A gap moved on to the nearest text `forward` or back, else back where
 *  the selection was. */
function carryGap(oldState: EditorState, state: EditorState, gap: GapCursor, forward: boolean): Transaction | null {
  const target =
    Selection.findFrom(gap.$from, forward ? 1 : -1, true) ??
    (oldState.doc.eq(state.doc) ? oldState.selection.map(state.doc, state.tr.mapping) : null);
  return target ? state.tr.setSelection(target) : null;
}

/**
 * One kind's keys, on its own node (`nodeName`): each kind's editor widget
 * adds its own (../create-agent-widget.ts), so each acts on its own
 * instances only — but a gap beside a widget is judged against every kind,
 * so no kind's keys carry the caret past another's. The caret's walk from
 * one widget into the next is the fields' (./caret.ts), and crosses kinds.
 */
export function agentWidgetKeysPlugin(nodeName: string): Plugin {
  const isWidget: IsWidget = (node) => node?.type.name === nodeName;
  // The arrow being handled now, while its transaction is applied; and the
  // widget to go into once the view shows the state it left.
  let arrow: Direction | null = null;
  let entering: { pos: number; direction: Direction } | null = null;
  let current: EditorView | null = null;
  return new Plugin({
    view: (view) => {
      current = view;
      let keyed: number | null = null;
      const update = () => {
        if (entering) {
          const { pos, direction } = entering;
          entering = null;
          enterFields(view, pos, direction);
        }
        const pos = selectedWidget(view.state, nodeName);
        if (pos === keyed) return;
        keyed = pos;
        const scope = pos === null ? null : scopeAt(view, pos);
        if (scope) flashControls(scope);
      };
      update();
      return {
        update,
        destroy: () => {
          current = null;
        },
      };
    },
    appendTransaction: (_transactions, oldState, state) => {
      const arrival = arrivalAt(oldState, state, arrow, isWidget);
      if (!arrival) return null;
      if ("carry" in arrival) return arrival.carry;
      // Into its fields, when it has any: the document keeps the selection
      // it had, and the caret goes to the field once the view updates.
      const dom = current?.nodeDOM(arrival.enter);
      if (!(dom instanceof HTMLElement) || !dom.querySelector(`[${WIDGET_FIELD}]`)) return null;
      entering = { pos: arrival.enter, direction: arrival.direction };
      return oldState.doc.eq(state.doc) ? state.tr.setSelection(oldState.selection.map(state.doc, state.tr.mapping)) : null;
    },
    props: {
      handleDOMEvents: {
        // Seen before any keymap: which arrow, if any, the selection that
        // follows comes from.
        keydown: (_view, event) => {
          const plain = !(event.altKey || event.metaKey || event.ctrlKey || event.shiftKey);
          arrow = plain && event.key === "ArrowUp" ? "up" : plain && event.key === "ArrowDown" ? "down" : null;
          if (arrow) queueMicrotask(() => (arrow = null));
          return false;
        },
      },
      decorations: (state) => {
        const pos = selectedWidget(state, nodeName);
        if (pos === null) return null;
        const node = state.doc.nodeAt(pos)!;
        return DecorationSet.create(state.doc, [
          Decoration.node(pos, pos + node.nodeSize, { "data-widget-selected": "", ...controlKeysAttributes() }),
        ]);
      },
      handleKeyDown: (view, event) => {
        if (enterWidget(view, event, nodeName) || typeIntoWidget(view, event, nodeName)) return true;
        const chord = controlChordOf(event);
        if (chord === null) return false;
        const pos = selectedWidget(view.state, nodeName);
        if (pos === null) return false;
        const scope = scopeAt(view, pos);
        if (scope) runBlockControl(scope, chord);
        return true;
      },
    },
  });
}
