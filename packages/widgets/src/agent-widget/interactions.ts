/**
 * The keys on the fallback agent widget (MET-322): the line a comment
 * naming a kind this build doesn't have becomes. Every kind this build has
 * is an interaction widget, keyed as the prompt widget is
 * (../prompt/interactions.ts); this one is a plain block, keyed as a drawn
 * block is (../block-controls): the caret selects it as one block, and
 * while it is selected it wears the selection's tint and the keys are on
 * it. ⌥ with a digit runs its control (Remove) — consumed either way, so ⌥
 * never types over the block — and as the keys come onto it, its keycaps
 * flash up.
 *
 * A gap cursor never rests beside it: carried on to the nearest text the
 * way it was going, as a prompt widget's gap is.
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

/** A gap cursor that just landed beside one of `nodeName`'s widgets, moved
 *  on to the nearest text the way it was going, else back where the
 *  selection was. */
function carryGap(oldState: EditorState, state: EditorState, nodeName: string): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof GapCursor) || selection.eq(oldState.selection)) return null;
  const { $from } = selection;
  const beside = [$from.nodeBefore, $from.nodeAfter].some((node) => node?.type.name === nodeName);
  if (!beside) return null;
  const forward = $from.pos >= oldState.selection.from;
  const target =
    Selection.findFrom($from, forward ? 1 : -1, true) ??
    (oldState.doc.eq(state.doc) ? oldState.selection.map(state.doc, state.tr.mapping) : null);
  return target ? state.tr.setSelection(target) : null;
}

/** The fallback widget's keys, on its own node (`nodeName`). */
export function agentWidgetKeysPlugin(nodeName: string): Plugin {
  return new Plugin({
    view: (view) => {
      let keyed: number | null = null;
      const update = () => {
        const pos = selectedWidget(view.state, nodeName);
        if (pos === keyed) return;
        keyed = pos;
        const scope = pos === null ? null : scopeAt(view, pos);
        if (scope) flashControls(scope);
      };
      update();
      return { update };
    },
    appendTransaction: (_transactions, oldState, state) => carryGap(oldState, state, nodeName),
    props: {
      decorations: (state) => {
        const pos = selectedWidget(state, nodeName);
        if (pos === null) return null;
        const node = state.doc.nodeAt(pos)!;
        return DecorationSet.create(state.doc, [
          Decoration.node(pos, pos + node.nodeSize, { "data-widget-selected": "", ...controlKeysAttributes() }),
        ]);
      },
      handleKeyDown: (view, event) => {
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
