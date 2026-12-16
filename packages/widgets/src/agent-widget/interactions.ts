/**
 * The keys on an agent widget (MET-322), as on a prompt widget and a drawn
 * block (../block-controls): the caret selects the widget as one block
 * (the arrows, Backspace beside it), and while it is selected it wears the
 * selection's tint and the keys are on it. ⌥ with a digit then runs one of
 * its controls (Reset, Remove, Decline, Accept, a permission's option
 * with ⌥⇧) — consumed either way, so ⌥ never types over the block — and
 * now and then, as the keys come onto it, its keycaps flash up. The caret
 * goes into its fields and through them by the arrows (./caret.ts).
 */
import { NodeSelection, Plugin, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  CONTROL_SCOPE,
  controlChordOf,
  controlKeysAttributes,
  flashControls,
  runBlockControl,
} from "../block-controls/controls";
import { AGENT_WIDGET_NODE_NAME } from "./node";
import { enterWidget } from "./caret";

/** Where the selected agent widget is, if one is. */
function selectedWidget(state: EditorState): number | null {
  const { selection } = state;
  return selection instanceof NodeSelection && selection.node.type.name === AGENT_WIDGET_NODE_NAME
    ? selection.from
    : null;
}

/** The controls' scope inside the widget at `pos`. */
function scopeAt(view: EditorView, pos: number): Element | null {
  const dom = view.nodeDOM(pos) as HTMLElement | null;
  return dom?.querySelector(`[${CONTROL_SCOPE}]`) ?? null;
}

export function agentWidgetKeysPlugin(): Plugin {
  return new Plugin({
    view: (view) => {
      let keyed: number | null = null;
      const update = () => {
        const pos = selectedWidget(view.state);
        if (pos === keyed) return;
        keyed = pos;
        const scope = pos === null ? null : scopeAt(view, pos);
        if (scope) flashControls(scope);
      };
      update();
      return { update };
    },
    props: {
      decorations: (state) => {
        const pos = selectedWidget(state);
        if (pos === null) return null;
        const node = state.doc.nodeAt(pos)!;
        return DecorationSet.create(state.doc, [
          Decoration.node(pos, pos + node.nodeSize, { "data-widget-selected": "", ...controlKeysAttributes() }),
        ]);
      },
      handleKeyDown: (view, event) => {
        if (enterWidget(view, event)) return true;
        const chord = controlChordOf(event);
        if (chord === null) return false;
        const pos = selectedWidget(view.state);
        if (pos === null) return false;
        const scope = scopeAt(view, pos);
        if (scope) runBlockControl(scope, chord);
        return true;
      },
    },
  });
}
