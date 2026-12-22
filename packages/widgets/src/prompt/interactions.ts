/**
 * How the document treats a prompt widget (MET-248) — four rules, each
 * read off the widget's capabilities (./machine.ts), never its state:
 *
 * 1. Field: the draft takes typing only when `fieldEditable`. Otherwise
 *    nothing types into it and the caret is never left there.
 * 2. Removal: an edit removes a widget only when it is `removable`. Any
 *    other edit — a range delete, Cmd-A, a cut, typing over, undo, a drag —
 *    still applies, and the widget is put back where it was.
 * 3. Selection: only the keyboard selects a widget (Backspace/Delete from
 *    the neighbouring line, arrows onto a read-only field), never a click.
 *    A widget looks selected the same way whichever way it got there —
 *    picked by the keyboard or inside a text range: the selection's tint.
 *    A delete on a selected widget that can't be removed is refused out
 *    loud.
 * 4. Escape: what `escape` says (the composer key map and the face's
 *    global hotkey own it).
 * 5. Controls: the keys are on a widget while it is selected, or the
 *    selection is inside it (its draft): a chord runs one of its controls,
 *    and now and then, as the keys come onto it, the keycaps flash up
 *    (../block-controls).
 *
 * Plus paste: a pasted (or drag-copied) widget is always a fresh one —
 * never a second widget on another's session. A drag that moves a widget
 * keeps it as it is: the same widget, with its round and its answer.
 */
import type { Editor } from "@tiptap/core";
import type { Node as PMNode, Slice } from "@tiptap/pm/model";
import { Fragment, Slice as PMSlice } from "@tiptap/pm/model";
import {
  AllSelection,
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { isInteractionWidget, PROMPT_NODE_NAME } from "./node";
import {
  CONTROL_SCOPE,
  controlChordOf,
  controlKeysAttributes,
  flashControls,
  runBlockControl,
} from "../block-controls/controls";
import { indexedNodesWhere } from "../node-index";
import { capabilitiesOf, type WidgetCapabilities } from "./machine";
import { draftClosed, type PromptWidgetsApi } from "./widgets-service";
import {
  newPromptBlobInstanceId,
  promptDraftRange,
  restoreDroppedWidgets,
  selectionDraft,
} from "./doc-helpers";

/** What `node` (a widget) allows now. An id-less widget has no state yet:
 *  it is a fresh composer. */
export function widgetCapabilities(
  prompts: PromptWidgetsApi,
  node: PMNode,
): WidgetCapabilities {
  const blobId = node.attrs.blobId as string | null;
  const widget = blobId ? prompts.get(blobId) : undefined;
  return capabilitiesOf(widget?.state ?? { name: "composing", confirmingTrust: false }, {
    summoned: Boolean(node.attrs.summoned),
    closed: widget ? draftClosed(widget) : false,
  });
}

type SelectionState = {
  /** The widget the keyboard selected. */
  selected: string | null;
  /** The draft a Cmd-A just selected — the next one goes to the whole
   *  document. Remembered rather than read off the selection: an empty
   *  draft's caret already spans it. */
  draftSelectedAll?: string;
};

const interactionsKey = new PluginKey<SelectionState>("promptInteractions");

/** The widget the keyboard selected, if the selection still is it. */
function selectedWidget(
  state: EditorState,
): { node: PMNode; pos: number } | null {
  const { selection } = state;
  if (!(selection instanceof NodeSelection)) return null;
  if (!isInteractionWidget(selection.node)) return null;
  const selected = interactionsKey.getState(state)?.selected ?? null;
  const blobId = selection.node.attrs.blobId as string | null;
  if (!blobId || blobId !== selected) return null;
  return { node: selection.node, pos: selection.from };
}

/** Select the widget at `pos` the way the keyboard does. */
export function selectWidget(tr: Transaction, pos: number): Transaction {
  const node = tr.doc.nodeAt(pos);
  return tr
    .setSelection(NodeSelection.create(tr.doc, pos))
    .setMeta(interactionsKey, {
      selected: (node?.attrs.blobId as string | null) ?? null,
    });
}

/** Caret at the end of the widget's draft. */
function enterDraft(editor: Editor, blobId: string): boolean {
  const range = promptDraftRange(editor.state.doc, blobId);
  if (!range) return false;
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, range.to),
    ),
  );
  return true;
}

/**
 * Catch the editor's selection up with the browser's caret before a
 * delete key decides anything. The browser moves the caret itself for
 * Home, End and the arrows, and ProseMirror reads it on the
 * selectionchange that follows — which, under load, can arrive after the
 * next key. A Backspace read against the stale caret misses "start of the
 * line below a widget" and falls through to the browser's own delete,
 * which merges the line into the widget's draft and parses back as a
 * second copy of the widget holding that line. A control's chord reads it
 * too: which widget the keys are on.
 */
export function syncSelectionFromDOM(editor: Editor): void {
  syncViewSelection(editor.view);
}

function syncViewSelection(view: EditorView): void {
  const { selection } = view.state;
  if (!(selection instanceof TextSelection) || !view.hasFocus()) return;
  const caret = domCaret(view);
  if (!caret) return;
  const { anchor, head } = caret;
  if (anchor === selection.anchor && head === selection.head) return;
  const { doc } = view.state;
  const $anchor = doc.resolve(anchor);
  const $head = doc.resolve(head);
  if (!$anchor.parent.inlineContent || !$head.parent.inlineContent) return;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.between($anchor, $head)),
  );
}

/** The browser's caret in the editor, as document positions; null when it
 *  is elsewhere or has none there. */
function domCaret(view: EditorView): { anchor: number; head: number } | null {
  const root = view.root as Document;
  const dom = root.getSelection?.() ?? document.getSelection();
  const { anchorNode, focusNode } = dom ?? {};
  if (!dom || !anchorNode || !focusNode) return null;
  if (!view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return null;
  try {
    return {
      anchor: view.posAtDOM(anchorNode, dom.anchorOffset),
      head: view.posAtDOM(focusNode, dom.focusOffset),
    };
  } catch {
    return null;
  }
}

/**
 * Backspace with the caret at the start of the line right after a widget:
 * select the widget (an empty line goes, as it would have). Never lands the
 * caret inside the draft, and never deletes the widget in one press.
 */
export function backspaceIntoWidget(editor: Editor): boolean {
  const { state } = editor;
  const { selection } = state;
  if (!selection.empty || selectionDraft(state)) return false;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parentOffset !== 0) return false;
  const before = state.doc.resolve($from.before());
  const widget = before.nodeBefore;
  if (!widget || !isInteractionWidget(widget)) return false;
  const widgetPos = before.pos - widget.nodeSize;
  const tr = state.tr;
  if ($from.parent.content.size === 0) tr.delete($from.before(), $from.after());
  editor.view.dispatch(selectWidget(tr, widgetPos));
  return true;
}

/** Delete with the caret at the end of the line right before a widget:
 *  select the widget. */
export function deleteIntoWidget(editor: Editor): boolean {
  const { state } = editor;
  const { selection } = state;
  if (!selection.empty || selectionDraft(state)) return false;
  const { $from } = selection;
  if (!$from.parent.isTextblock) return false;
  if ($from.parentOffset !== $from.parent.content.size) return false;
  const after = state.doc.resolve($from.after());
  if (!isInteractionWidget(after.nodeAfter)) return false;
  editor.view.dispatch(selectWidget(state.tr, after.pos));
  return true;
}

/**
 * A range delete (Backspace, Delete and their word/line variants) over a
 * widget the range covers only through its draft — a select-all with the
 * widget opening or closing the document hands back such a range, since a
 * text selection can't start or end beside it. The range is deleted from
 * the widget's edge, so the widget goes the way it would from the middle
 * of the document (or is put back while it works) instead of keeping a
 * cleared draft.
 */
export function deleteRangeOverWidgets(editor: Editor): boolean {
  const range = rangeOverWidgets(editor.state);
  if (!range) return false;
  editor.view.dispatch(
    editor.state.tr.delete(range.from, range.to).scrollIntoView(),
  );
  return true;
}

/** The selection widened to the edges of the widgets it covers through
 *  their drafts (see deleteRangeOverWidgets); null when it covers none
 *  that way. */
function rangeOverWidgets(
  state: EditorState,
): { from: number; to: number } | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  let { from, to } = selection;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!isInteractionWidget(node)) return true;
    if (rangeCovers(state, pos, node)) {
      from = Math.min(from, pos);
      to = Math.max(to, pos + node.nodeSize);
    }
    return false;
  });
  return from === selection.from && to === selection.to ? null : { from, to };
}

/** Typing over such a range: the same widening, the text in its place —
 *  in the document, never in a widget the delete left next to it. */
function typeOverWidgets(view: EditorView, text: string): boolean {
  const range = rangeOverWidgets(view.state);
  if (!range) return false;
  const tr = view.state.tr.delete(range.from, range.to);
  const caret = insertDocumentText(tr, tr.mapping.map(range.from), text);
  tr.setSelection(TextSelection.create(tr.doc, caret));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** Insert `text` at `pos` in a document text block: the one `pos` is in,
 *  or a new paragraph there when it's between blocks. Returns the
 *  position after the text. */
function insertDocumentText(tr: Transaction, pos: number, text: string): number {
  const $at = tr.doc.resolve(pos);
  let depth = 0;
  while (depth < $at.depth && !isInteractionWidget($at.node(depth + 1))) {
    depth++;
  }
  if (depth === $at.depth && $at.parent.inlineContent) {
    tr.insertText(text, pos);
    return pos + text.length;
  }
  // Between blocks at `depth` — before the widget `pos` was inside, if any.
  const at = depth === $at.depth ? pos : $at.before(depth + 1);
  const $between = tr.doc.resolve(at);
  // Into a text block right there (the one a delete left behind, say)...
  const after = $between.nodeAfter;
  if (after?.isTextblock) {
    tr.insertText(text, at + 1);
    return at + 1 + text.length;
  }
  const before = $between.nodeBefore;
  if (before?.isTextblock) {
    tr.insertText(text, at - 1);
    return at - 1 + text.length;
  }
  // ...or a paragraph of its own.
  const { schema } = tr.doc.type;
  tr.insert(at, schema.nodes.paragraph.create(null, schema.text(text)));
  return at + 1 + text.length;
}

/**
 * A printable key on a selected widget, before it types: into the field
 * when it takes typing — the key then types there as any other would —
 * and swallowed otherwise. Left to the keypress, the first character
 * would be inserted by hand under the node selection and the rest typed
 * wherever the browser's own caret was, which WebKit doesn't move into
 * the draft: the first character in the widget, the rest on the next line.
 */
function typeIntoSelectedWidget(
  view: EditorView,
  event: KeyboardEvent,
  prompts: PromptWidgetsApi,
): boolean {
  if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return false;
  if (event.isComposing) return false;
  const field = selectedWidgetField(view.state, prompts);
  if (field === null) return false;
  if (field === "closed") return true;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, field.to)),
  );
  return false;
}

/** The selected widget's field: its range when it takes typing,
 *  "closed" when it doesn't, null with no widget selected. */
function selectedWidgetField(
  state: EditorState,
  prompts: PromptWidgetsApi,
): { to: number } | "closed" | null {
  const selected = selectedWidget(state);
  if (!selected) return null;
  if (!widgetCapabilities(prompts, selected.node).fieldEditable) return "closed";
  const range = promptDraftRange(
    state.doc,
    selected.node.attrs.blobId as string,
  );
  return range ?? "closed";
}

/**
 * Backspace or Delete on a selected widget: deleted when it is removable
 * (left to the default delete), otherwise refused — the key is consumed and
 * the widget says why.
 */
export function deleteSelectedWidget(
  editor: Editor,
  prompts: PromptWidgetsApi,
): boolean {
  const selected = selectedWidget(editor.state);
  if (!selected) return false;
  if (widgetCapabilities(prompts, selected.node).removable) return false;
  const blobId = selected.node.attrs.blobId as string;
  prompts.refuseRemoval(blobId);
  return true;
}

/** Enter on a selected widget: into its field when it takes typing. */
export function enterSelectedWidget(
  editor: Editor,
  prompts: PromptWidgetsApi,
): boolean {
  const selected = selectedWidget(editor.state);
  if (!selected) return false;
  if (widgetCapabilities(prompts, selected.node).fieldEditable) {
    enterDraft(editor, selected.node.attrs.blobId as string);
  }
  return true;
}

/** Cmd-A in a draft selects the draft first; a second press falls
 *  through to the whole document. */
export function selectAllInDraft(editor: Editor): boolean {
  const { state } = editor;
  const draft = selectionDraft(state);
  if (!draft) return false;
  if (interactionsKey.getState(state)?.draftSelectedAll === draft.blobId) {
    return false;
  }
  editor.view.dispatch(
    state.tr
      .setSelection(TextSelection.create(state.doc, draft.from, draft.to))
      .setMeta(interactionsKey, {
        selected: null,
        draftSelectedAll: draft.blobId,
      }),
  );
  return true;
}

/**
 * Where an arrow key lands next to a widget whose field doesn't take
 * typing: the widget, selected, instead of its draft. Null when the field
 * is editable (the caller enters it as before).
 */
export function arrowOntoReadOnlyWidget(
  state: EditorState,
  prompts: PromptWidgetsApi,
  widgetPos: number,
): Transaction | null {
  const node = state.doc.nodeAt(widgetPos);
  if (!node || !isInteractionWidget(node)) return null;
  if (widgetCapabilities(prompts, node).fieldEditable) return null;
  return selectWidget(state.tr, widgetPos);
}

/**
 * The widgets whose start or end a step of `tr` replaced — the only way a
 * step drops one (it may put it back the same step: a rewrite). Only the
 * replaced ranges are walked, and typing (inside a widget's draft too)
 * replaces none of a widget's edges: two walks of an 8,000-line document
 * cost ~1.5 ms a keystroke. Each as it was before the step.
 */
function replacedWidgets(tr: Transaction, matches: (node: PMNode) => boolean): PMNode[] {
  const found: PMNode[] = [];
  tr.steps.forEach((step, index) => {
    step.getMap().forEach((from, to) => {
      if (from === to) return;
      tr.docs[index].nodesBetween(from, to, (node, pos) => {
        if (!matches(node)) return true;
        if (from <= pos || to >= pos + node.nodeSize) found.push(node);
        return false;
      });
    });
  });
  return found;
}

const replacedAWidgetEdge = (tr: Transaction) => replacedWidgets(tr, isInteractionWidget).length > 0;

/**
 * A widget the document lost — deleted, cut, taken by a range delete or a
 * rewrite of the file — is `removed`: what its round asked is no longer
 * asked. A widget put back right after (a working one can't be removed) or
 * found again in the rewrite hasn't left: the widgets an edit touched are
 * looked up in the node index once the edit has settled, and only then.
 * Typing touches none. One that comes back later (an undo, a paste of what
 * was cut) has `returned`. For the indexed nodes `matches` takes, by id.
 */
export function widgetRemovalsPlugin({
  matches,
  idOf,
  removed,
  returned,
}: {
  matches: (node: PMNode) => boolean;
  idOf: (node: PMNode) => string | null;
  /** Gone, as it was. */
  removed: (node: PMNode) => void;
  /** Back, as it is now. */
  returned: (node: PMNode) => void;
}): Plugin {
  let touched: PMNode[] = [];
  const gone = new Set<string>();
  return new Plugin({
    appendTransaction(transactions) {
      for (const tr of transactions) touched.push(...replacedWidgets(tr, matches));
      return null;
    },
    view: () => ({
      update(view, prevState) {
        const changed = view.state.doc !== prevState.doc;
        if (touched.length === 0 && !(changed && gone.size > 0)) return;
        const present = new Map<string, PMNode>();
        for (const { node } of indexedNodesWhere(view.state, matches)) {
          const id = idOf(node);
          if (id) present.set(id, node);
        }
        for (const id of gone) {
          const node = present.get(id);
          if (!node) continue;
          gone.delete(id);
          returned(node);
        }
        for (const node of touched) {
          const id = idOf(node);
          if (!id || present.has(id) || gone.has(id)) continue;
          gone.add(id);
          removed(node);
        }
        touched = [];
      },
    }),
  });
}

/** An interaction widget the document lost leaves its round, as its ✕
 *  does (`prompts.removed`); back, it is on it again (`prompts.returned`). */
export function promptRemovalsPlugin(
  prompts: Pick<PromptWidgetsApi, "removed" | "returned">,
): Plugin {
  const blobIdOf = (node: PMNode) => node.attrs.blobId as string;
  return widgetRemovalsPlugin({
    matches: isInteractionWidget,
    idOf: blobIdOf,
    removed: (node) => prompts.removed(blobIdOf(node)),
    returned: (node) => prompts.returned(blobIdOf(node)),
  });
}

/**
 * Put back every widget the edit removed that can't be removed now: the
 * rest of the edit stands. Runs ahead of the empty-document keeper, so a
 * document cleared around a working widget gets that widget back, not a
 * fresh composer beside it.
 */
export function restoreKeptWidgetsTr(
  transactions: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
  prompts: PromptWidgetsApi,
): Transaction | null {
  if (!transactions.some(replacedAWidgetEdge)) return null;
  const mapping = new Mapping();
  for (const tr of transactions) mapping.appendMapping(tr.mapping);
  const tr = newState.tr;
  // Through the edit, then past what this restore already put back: two
  // widgets the edit collapsed onto one spot go back in their order.
  const restored = restoreDroppedWidgets(
    {
      before: indexedNodesWhere(oldState, isInteractionWidget),
      after: indexedNodesWhere(newState, isInteractionWidget),
    },
    tr,
    (pos) => tr.mapping.map(mapping.map(pos, -1), 1),
    { keep: (node) => !widgetCapabilities(prompts, node).removable },
  );
  return restored > 0 ? tr : null;
}

/**
 * Paste into a prompt draft. ProseMirror's default fit would turn pasted
 * paragraphs after the first one into sibling document blocks; by inserting
 * the clipboard's plain text as-is, multi-line content stays INSIDE the
 * widget (MET-257). Newline characters are the same line breaks the draft
 * already reads back via textBetween, so no extra node building is needed.
 */
function pasteIntoDraft(
  view: EditorView,
  event: ClipboardEvent,
  _slice: Slice,
  prompts: PromptWidgetsApi,
): boolean {
  const draft = selectionDraft(view.state);
  if (!draft) return false;
  const { selection } = view.state;
  if (selection.from < draft.from || selection.to > draft.to) return false;
  const widget = prompts.get(draft.blobId);
  if (!capabilitiesOf(widget.state, { summoned: false, closed: draftClosed(widget) }).fieldEditable) return true;
  const text = event.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n");
  // No plain text (e.g. HTML-only clipboard) leaves the parsed slice to
  // ProseMirror's default handling instead of replacing the draft with
  // nothing (MET-257).
  if (!text) return false;
  view.dispatch(view.state.tr.insertText(text).scrollIntoView());
  return true;
}

/** The modifier that turns a drag-move into a copy (ProseMirror's own). */
const COPY_KEY =
  typeof navigator !== "undefined" && /Mac|iP(hone|[oa]d)/.test(navigator.platform)
    ? "altKey"
    : "ctrlKey";

/** A pasted widget with an identity of its own: a prompt widget as a
 *  fresh composer, with no session; any other interaction widget still
 *  answering the session that placed it. */
function freshWidgets(fragment: Fragment): Fragment {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    if (isInteractionWidget(node)) {
      const composer = node.type.name === PROMPT_NODE_NAME;
      nodes.push(
        node.type.create(
          { ...node.attrs, blobId: newPromptBlobInstanceId(), ...(composer ? { taskId: null } : {}) },
          node.content,
          node.marks,
        ),
      );
    } else {
      nodes.push(node.copy(freshWidgets(node.content)));
    }
  });
  return Fragment.from(nodes);
}

/** Whether a text selection covers the widget at `pos`. A text selection
 *  can't start or end beside a widget that opens or closes the document,
 *  so it lands in the draft instead: one that runs from the draft's start
 *  past the widget, or from before it to the draft's end, covers it too. */
function rangeCovers(state: EditorState, pos: number, node: PMNode): boolean {
  const { selection } = state;
  if (selection.empty || selection instanceof NodeSelection) return false;
  if (selection instanceof AllSelection) return true;
  const end = pos + node.nodeSize;
  const draftFrom = pos + 2;
  const draftTo = pos + 1 + (node.firstChild?.nodeSize ?? 2) - 1;
  return (
    (selection.from <= draftFrom && selection.to >= end) ||
    (selection.from <= pos && selection.to >= draftTo)
  );
}

/** The widget the keys are on (rule 5): the one selected, or the one the
 *  selection is all inside. */
function widgetWithKeys(
  state: EditorState,
): { node: PMNode; pos: number } | null {
  const selected = selectedWidget(state);
  if (selected) return selected;
  const { $from, to } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (!isInteractionWidget(node)) continue;
    const pos = $from.before(depth);
    return to <= pos + node.nodeSize ? { node, pos } : null;
  }
  return null;
}

/** A control's chord on the widget the keys are on runs its control —
 *  consumed either way, so ⌥ never types a character there instead. */
function runWidgetControl(view: EditorView, event: KeyboardEvent): boolean {
  // ⌥ going down: the selection caught up, so the keycaps show on the
  // widget the caret really is in.
  if (event.key === "Alt") {
    syncViewSelection(view);
    return false;
  }
  const chord = controlChordOf(event);
  if (chord === null) return false;
  syncViewSelection(view);
  const widget = widgetWithKeys(view.state);
  if (!widget) return false;
  const scope = (view.nodeDOM(widget.pos) as HTMLElement | null)?.querySelector(
    `[${CONTROL_SCOPE}]`,
  );
  if (scope) runBlockControl(scope, chord);
  return true;
}

/** The selected look — one attribute on each selected widget's node
 *  view, whether the keyboard picked it or a text range covers it; the
 *  CSS (tiptap.css) and the face draw it — and the keys' (rule 5), on the
 *  widget they are on. Only a range is looked up in the index: a caret
 *  (every keystroke) covers nothing. */
function widgetDecorations(state: EditorState): DecorationSet {
  const selected = selectedWidget(state);
  const keyed = widgetWithKeys(state);
  const { from, to } = state.selection;
  const covered =
    from === to
      ? []
      : indexedNodesWhere(state, isInteractionWidget).filter(
          ({ pos, node }) => selected?.pos === pos || rangeCovers(state, pos, node),
        );
  const decorations = covered.map(({ pos, node }) =>
    Decoration.node(pos, pos + node.nodeSize, {
      "data-widget-selected": "",
      ...(keyed?.pos === pos ? controlKeysAttributes() : {}),
    }),
  );
  if (keyed && !covered.some(({ pos }) => pos === keyed.pos)) {
    decorations.push(
      Decoration.node(keyed.pos, keyed.pos + keyed.node.nodeSize, controlKeysAttributes()),
    );
  }
  return DecorationSet.create(state.doc, decorations);
}

/** The widget rules that ride the editor's plugins rather than its key
 *  map: the selection state and its look, clicks, typing, and paste. */
export function promptInteractionsPlugin(prompts: PromptWidgetsApi): Plugin {
  // Whether the drop in progress moves what's dragged (ProseMirror's
  // default) or copies it (Alt on a Mac, Ctrl elsewhere). The drop event
  // reaches handleDOMEvents before ProseMirror transforms the slice.
  let dropCopies = false;
  return new Plugin<SelectionState>({
    key: interactionsKey,
    // Rule 5: the keys coming onto a widget may flash its keycaps.
    view: (view) => {
      /** The widget the keys were on, by its id. */
      let keyed: string | null = null;
      const update = () => {
        const widget = widgetWithKeys(view.state);
        const id = (widget?.node.attrs.blobId as string | null | undefined) ?? null;
        if (id === keyed) return;
        keyed = id;
        if (!widget) return;
        const scope = (view.nodeDOM(widget.pos) as HTMLElement | null)?.querySelector(
          `[${CONTROL_SCOPE}]`,
        );
        if (scope) flashControls(scope);
      };
      update();
      return { update };
    },
    state: {
      init: () => ({ selected: null }),
      apply(tr, value, _old, newState) {
        const meta = tr.getMeta(interactionsKey) as SelectionState | undefined;
        if (meta) return meta;
        // Any other edit or selection move ends a Cmd-A in a draft.
        if (value.draftSelectedAll && (tr.docChanged || tr.selectionSet)) {
          value = { selected: value.selected };
        }
        if (!value.selected) return value;
        // Kept only while the selection still is that widget.
        const { selection } = newState;
        return selection instanceof NodeSelection &&
          selection.node.attrs.blobId === value.selected
          ? value
          : { selected: null };
      },
    },
    props: {
      decorations: widgetDecorations,
      // A click on the card never selects it: not a Cmd/Ctrl-click, not a
      // triple-click. Clicks inside the draft place a caret as ever.
      handleClickOn: (_view, _pos, node, _nodePos, _event, direct) =>
        direct && isInteractionWidget(node),
      handleTripleClickOn: (_view, _pos, node, _nodePos, _event, direct) =>
        direct && isInteractionWidget(node),
      handleKeyDown: (view, event) =>
        runWidgetControl(view, event) ||
        typeIntoSelectedWidget(view, event, prompts),
      handlePaste(view, event, slice) {
        return pasteIntoDraft(view, event, slice, prompts);
      },
      handleTextInput(view, _from, _to, text) {
        // Over a widget the range covers through its draft: replaced from
        // the widget's edge, as Delete does.
        if (typeOverWidgets(view, text)) return true;
        // A read-only field takes no typing (the belt — the caret isn't
        // left there).
        const draft = selectionDraft(view.state);
        if (draft) {
          const widget = prompts.get(draft.blobId);
          return !capabilitiesOf(widget.state, { summoned: false, closed: draftClosed(widget) }).fieldEditable;
        }
        // Typing on a selected widget goes into its field — never replaces
        // the widget, which is what ProseMirror would do to a selected node.
        // The belt for input that skips keydown (handleKeyDown moves the
        // caret in first).
        const field = selectedWidgetField(view.state, prompts);
        if (field === null) return false;
        if (field === "closed") return true;
        const tr = view.state.tr.insertText(text, field.to);
        tr.setSelection(TextSelection.create(tr.doc, field.to + text.length));
        view.dispatch(tr);
        return true;
      },
      handleDOMEvents: {
        drop(_view, event) {
          dropCopies = event[COPY_KEY];
          return false;
        },
      },
      transformPasted(slice: Slice, view) {
        const moving = view.dragging?.move === true && !dropCopies;
        dropCopies = false;
        return moving
          ? slice
          : new PMSlice(freshWidgets(slice.content), slice.openStart, slice.openEnd);
      },
    },
  });
}
