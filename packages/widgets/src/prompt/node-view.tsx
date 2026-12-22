/**
 * Renderer half of the aiPrompt widget (schema base + markdown serializer
 * live in node.ts; pure doc helpers in doc-helpers.ts): the React node view
 * hosting the PromptBlob chrome, the empty-document keeper, and the "/"
 * summon.
 *
 * The draft the user types is document content — the widget's `promptDraft`
 * child, rendered through NodeViewContent. That is what puts the composer
 * inside the editor's own lifecycle: the caret in a prompt is an ordinary
 * ProseMirror selection, so the tab layout's selection memory, the viewport
 * memory and the focus arbiter all reach it without knowing widgets exist.
 *
 * Keeper — the "active by default on new documents" rule: an editor whose
 * document has no real content always carries exactly one aiPrompt node at
 * its start, and it comes back if deleted while the doc is still empty.
 * Keeper transactions are UI-only: they don't join the undo history (a ⌘Z
 * fight with reinsertion) and they carry UI_ONLY_TRANSACTION_META so the
 * autosave path ignores them.
 *
 * Summon — typing "/" in an empty paragraph (top-level, or nested purely in
 * bullet/ordered lists) replaces it with a widget and puts the caret in its
 * draft; Esc or a second "/" while the draft is empty reverts it to a
 * literal "/". In an empty doc the keeper widget already exists, so "/" just
 * moves the caret there. Docs with content are never force-populated, and
 * deleting the widget there is final.
 */
import { NodeViewWrapper, NodeViewContent } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import { Plugin } from "@tiptap/pm/state";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { GapCursor } from "@tiptap/pm/gapcursor";
import Suggestion from "@tiptap/suggestion";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { AiPromptNodeBase, isInteractionWidget, PromptDraftNodeBase, PROMPT_NODE_NAME } from "./node";
import { ENTERED_FROM_ABOVE } from "./state";
import { UI_ONLY_TRANSACTION_META } from "../define-widget";
import {
  deleteWidgetTr,
  docHasPromptNode,
  docHasRealContent,
  findPromptNodeId,
  newPromptBlobInstanceId,
  removeToParagraphTr,
  revertToSlashTr,
  selectionDraft,
  selectionSummonTr,
  selectPromptDraftTr,
  slashSummonTr,
  trailingParagraphTr,
} from "./doc-helpers";
import type { PromptReference } from "./doc-helpers";
import { PromptBlob } from "./ui/prompt-blob";
import { inertPromptWidgets, type PromptWidgetsApi } from "./widgets-service";
import {
  arrowOntoReadOnlyWidget,
  backspaceIntoWidget,
  deleteIntoWidget,
  deleteRangeOverWidgets,
  deleteSelectedWidget,
  enterSelectedWidget,
  syncSelectionFromDOM,
  promptInteractionsPlugin,
  promptRemovalsPlugin,
  restoreKeptWidgetsTr,
  selectAllInDraft,
  widgetCapabilities,
} from "./interactions";
import { promptChangeTrackingPlugin } from "./change-tracking";
import { promptChangeGutterPlugin, revealPromptChange } from "./change-gutter";
import { promptSeatPlugin } from "./seat";
import {
  documentMenu,
  getMentionService,
  mentionPopupHasResults,
} from "./composer/mention-bridge";
import { mentionSuggestion, type MentionRow } from "./composer/mention-suggestion";
import { dispatchComposerKey } from "./composer/key-bridge";
import { PROMPT_MENTION_NAME } from "./composer/mention-node";
import { readDraftNode } from "./composer/draft-text";
import { reactNodeView } from "../react-node-view";
import { usePromptWidgetHost } from "./host-context";
import type { PromptWidgetHost } from "./host";
import type { Node as PMNode } from "@tiptap/pm/model";

export interface AiPromptNodeOptions {
  /** Absolute path of the host document (empty in schema-only contexts). */
  filePath: string;
  /** Workspace root the prompt's session is scoped to. */
  basePath: string;
  /** Every prompt widget's state (./widgets-service.ts). */
  prompts: PromptWidgetsApi;
}

/**
 * Move the caret across a widget boundary for ArrowUp (dir -1) / ArrowDown
 * (dir 1): out of a draft into the neighbouring textblock, or from a
 * neighbouring block into the draft. Returns false whenever the caret is not
 * at the textblock's edge in that direction, so ordinary line movement stays
 * native.
 */
function arrowAcrossWidget(
  editor: NodeViewProps["editor"],
  prompts: PromptWidgetsApi,
  dir: -1 | 1,
): boolean {
  const { state, view } = editor;
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  if (!view.endOfTextblock(dir < 0 ? "up" : "down")) return false;
  if (selectionDraft(state)) {
    const target = draftExitTarget(state, dir);
    if (!target) return dir > 0 && enterKindBelow(view, state, prompts);
    view.dispatch(state.tr.setSelection(target).scrollIntoView());
    return true;
  }
  const entry = draftEntryTarget(state, dir);
  if (!entry) return false;
  // A field that doesn't take typing is never entered: the widget is
  // selected instead.
  const onto = arrowOntoReadOnlyWidget(state, prompts, entry.widgetPos);
  view.dispatch(
    (onto ?? state.tr.setSelection(entry.target)).scrollIntoView(),
  );
  // From above, a question's options come before its field: the widget
  // takes the keys onto the first one (deriveChoiceKey). Any other widget
  // ignores it.
  const blobId = state.doc.nodeAt(entry.widgetPos)?.attrs.blobId;
  if (!onto && dir > 0 && blobId) {
    dispatchComposerKey(blobId, { key: ENTERED_FROM_ABOVE, shiftKey: false });
  }
  return true;
}

/**
 * Newline inside a draft. HardBreak's own default keymap (Shift-Enter /
 * Mod-Enter) calls its `setHardBreak` command, which bails out whenever the
 * selection's immediate parent is an isolating node
 * (`selection.$from.parent.type.spec.isolating`) — exactly what the draft is
 * (node.ts), by design, to fence Backspace/joins/drags from crossing its
 * edge. That guard silently swallows the built-in shortcut inside a draft,
 * so it needs its own insertion that doesn't route through that command.
 */
function insertDraftHardBreak(editor: NodeViewProps["editor"]): boolean {
  const { state, view } = editor;
  // $from-only guard is not enough here: a drag selection can start in the
  // draft and end in the document beyond it, and replacing that range would
  // delete content outside the widget.
  const draft = selectionDraft(state);
  if (!draft || state.selection.to > draft.to) return false;
  const hardBreak = state.schema.nodes.hardBreak;
  if (!hardBreak) return false;
  view.dispatch(
    state.tr.replaceSelectionWith(hardBreak.create()).scrollIntoView(),
  );
  return true;
}

/**
 * Down out of a draft straight onto an interaction widget of another kind
 * (a proposal right under a prompt widget): into its draft, entered from
 * above as from the text over it, so its kind takes the caret on to what
 * comes first. False otherwise: onto a prompt widget the key goes on as it
 * always has.
 */
function enterKindBelow(
  view: NodeViewProps["editor"]["view"],
  state: EditorState,
  prompts: PromptWidgetsApi,
): boolean {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    if (!isInteractionWidget($from.node(d))) continue;
    const after = $from.after(d);
    const below = state.doc.nodeAt(after);
    if (!below || !isInteractionWidget(below) || below.type.name === PROMPT_NODE_NAME) return false;
    const blobId = below.attrs.blobId as string | null;
    if (!blobId) return false;
    // A draft that takes no typing is never entered: the widget is
    // selected instead, as from the text above.
    const onto = arrowOntoReadOnlyWidget(state, prompts, after);
    if (onto) {
      view.dispatch(onto.scrollIntoView());
      return true;
    }
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, after + 2)).scrollIntoView());
    dispatchComposerKey(blobId, { key: ENTERED_FROM_ABOVE, shiftKey: false });
    return true;
  }
  return false;
}

/** Leaving the draft: the selection in the block next to the widget, or
 *  null at the doc's edge — the key falls through, and gapBesideWidgetTr
 *  keeps the gap cursor it would offer off the widget. */
function draftExitTarget(state: EditorState, dir: -1 | 1): Selection | null {
  const { $from } = state.selection;
  let widgetDepth = -1;
  for (let d = $from.depth; d > 0; d--) {
    if (isInteractionWidget($from.node(d))) {
      widgetDepth = d;
      break;
    }
  }
  if (widgetDepth < 0) return null;
  const edge = dir < 0 ? $from.before(widgetDepth) : $from.after(widgetDepth);
  const target = Selection.near(state.doc.resolve(edge), dir);
  const escaped =
    target.$from.pos !== $from.pos && !selectionDraft({ selection: target });
  return escaped ? target : null;
}

/** A gap cursor never rests against a widget: that spot renders as a stray
 *  line above/below the card, which reads as a caret in the widget's
 *  parent. Every route there (arrows off a draft's edge or the doc's, a
 *  click in the card's margin, a raw position restored or clicked in the
 *  gutter) lands here, and is carried on to the nearest text in the
 *  direction of travel — or, with none that way, left where it was. */
function gapBesideWidgetTr(
  oldState: EditorState,
  state: EditorState,
): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof GapCursor)) return null;
  const { $from } = selection;
  const beside = [$from.nodeBefore, $from.nodeAfter].some(
    (node) => isInteractionWidget(node),
  );
  if (!beside) return null;
  const dir = $from.pos < oldState.selection.from ? -1 : 1;
  const stay =
    oldState.doc.eq(state.doc) && oldState.selection instanceof TextSelection
      ? TextSelection.create(
          state.doc,
          oldState.selection.anchor,
          oldState.selection.head,
        )
      : null;
  const target =
    Selection.findFrom($from, dir, true) ??
    stay ??
    Selection.findFrom($from, -dir, true);
  return target ? state.tr.setSelection(target) : null;
}

/** Entering a draft: only when the top-level sibling in that direction is a
 *  widget (nested contexts keep native movement). */
function draftEntryTarget(
  state: EditorState,
  dir: -1 | 1,
): { target: Selection; widgetPos: number } | null {
  const { $from } = state.selection;
  const $edge = state.doc.resolve(dir < 0 ? $from.before(1) : $from.after(1));
  const neighbour = dir < 0 ? $edge.nodeBefore : $edge.nodeAfter;
  if (!neighbour || !isInteractionWidget(neighbour)) return null;
  const target = Selection.near($edge, dir);
  if (!selectionDraft({ selection: target })) return null;
  const widgetPos = dir < 0 ? $edge.pos - neighbour.nodeSize : $edge.pos;
  return { target, widgetPos };
}

/** The keeper's insertion, or null when the doc doesn't need one. */
function appendPromptTr(
  state: EditorState,
): { tr: Transaction; blobId: string } | null {
  if (docHasRealContent(state.doc) || docHasPromptNode(state.doc)) return null;
  const type = state.schema.nodes[PROMPT_NODE_NAME];
  if (!type) return null;
  const blobId = newPromptBlobInstanceId();
  // Top of the body: above the empty paragraph, so a fresh doc shows no
  // blank line before it (the paragraph below stays as the caret landing
  // spot for Escape/click-into-editor) — but after a leading frontmatter
  // node, whose doc position the content expression pins to 0 (MET-137).
  const first = state.doc.firstChild;
  const insertPos =
    first && first.type.name === "frontmatter" ? first.nodeSize : 0;
  // createAndFill, not create: the content expression requires a draft
  // child, and a widget without one has nowhere to put a caret.
  const node = type.createAndFill({ blobId });
  if (!node) return null;
  const tr = state.tr
    .insert(insertPos, node)
    .setMeta("addToHistory", false)
    .setMeta(UI_ONLY_TRANSACTION_META, true);
  return { tr, blobId };
}

/**
 * The widget's binding to its session, between the document node and the
 * prompt service: the session the file marker carries is adopted, the
 * widget's document is recorded, and the marker follows the service's
 * binding from then on.
 */
export function usePromptBinding({
  prompts,
  host,
  filePath,
  blobId,
  persistedTaskId,
  writeTaskId,
}: {
  prompts: PromptWidgetsApi;
  host: PromptWidgetHost;
  filePath: string;
  blobId: string | null;
  /** The session in the node's marker attr. */
  persistedTaskId: string | null;
  writeTaskId: (taskId: string | null) => void;
}) {
  // A widget restored from the file (MET-163) carries its session in the
  // node; adopting it is what makes the widget prompt that session instead
  // of opening a new one. A session that is gone for good is discarded
  // silently — the widget simply stays unbound and behaves as a fresh
  // composer, and the next prompt rebinds it, rewriting the marker.
  //
  // Nothing here touches the document. An unreachable answer is not
  // trustworthy enough to edit the user's file on: the local task database
  // is recreated from scratch on corruption AND on any schemaVersion bump
  // (adapters/tauri-db.ts), and a wiped database is indistinguishable from
  // "these sessions never existed". Acting on that by deleting nodes would
  // strip every widget from every open document as a side effect of an
  // infrastructure event. Leaving the id in the file costs nothing.
  //
  // The host is read through a ref and deliberately NOT a dependency: this
  // effect queries the task database, so re-running it is expensive, and its
  // real inputs are the three ids below. A host whose identity changed per
  // render once turned this into an unbounded read loop (each read updated a
  // collection, which re-rendered the provider, which re-ran the effect). The
  // host is stable again, but nothing about correctness here depends on that
  // — so it shouldn't depend on it.
  const hostRef = useRef(host);
  hostRef.current = host;
  // An unbind (below) cancels an adoption of the session it unbinds still
  // waiting on its answer: the marker it would adopt is the one the unbind
  // is taking out. An adoption of another session (the marker rewritten
  // from outside) goes on.
  const pendingRestore = useRef<{ taskId: string; cancel(): void } | null>(
    null,
  );
  useEffect(() => {
    if (!filePath || !blobId || !persistedTaskId) return;
    let cancelled = false;
    const pending = {
      taskId: persistedTaskId,
      cancel: () => {
        cancelled = true;
      },
    };
    pendingRestore.current = pending;
    void hostRef.current.isTaskReachable(persistedTaskId).then((reachable) => {
      if (cancelled || !reachable) return;
      prompts.restore(blobId, persistedTaskId);
    });
    return pending.cancel;
  }, [filePath, blobId, persistedTaskId, prompts]);

  // Where this widget lives, for the app's session → widget lookups (the
  // sidebar's "Jump"). Silent when unchanged.
  useLayoutEffect(() => {
    if (filePath && blobId) prompts.setDocument(blobId, filePath);
  }, [prompts, blobId, filePath]);

  // The file marker follows the widget's session: binding writes it, and
  // unbinding (Edit, dismiss, a stale turn) takes it out of the file. On
  // mount a binding the service already holds is written too — a send that
  // finished while the tab was hidden had no node view to write it. The one
  // thing a mount never does is erase: an unbound service may simply not
  // have adopted the persisted session yet.
  const boundTaskId = useSyncExternalStore(
    useCallback(
      (onChange: () => void) =>
        blobId ? prompts.subscribe(blobId, onChange) : () => {},
      [prompts, blobId],
    ),
    () => (blobId ? prompts.get(blobId).boundTaskId : null),
  );
  // Erasing needs an observed unbind (a session, then none) — not "no
  // session yet" seen on a mount, which StrictMode runs twice.
  const previous = useRef<string | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = boundTaskId;
    if (boundTaskId === null && before === null) return;
    if (boundTaskId === null && pendingRestore.current?.taskId === before) {
      pendingRestore.current.cancel();
    }
    if (persistedTaskId !== boundTaskId) writeTaskId(boundTaskId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundTaskId]);
}

function AiPromptNodeView(props: NodeViewProps) {
  const { filePath, basePath, prompts } = props.extension
    .options as AiPromptNodeOptions;
  const host = usePromptWidgetHost();
  const blobId = (props.node.attrs.blobId as string | null) ?? null;
  const persistedTaskId = (props.node.attrs.taskId as string | null) ?? null;

  // Repair id-less instances (schema defaults survive clipboard round-trips
  // — renderHTML doesn't carry attrs). One UI-only-ish attr write; the node
  // view re-renders with the id and mounts the widget then.
  const needsId = Boolean(filePath) && blobId === null;
  useEffect(() => {
    if (needsId) {
      props.updateAttributes({ blobId: newPromptBlobInstanceId() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsId]);

  usePromptBinding({
    prompts,
    host,
    filePath,
    blobId,
    persistedTaskId,
    writeTaskId: (taskId) => props.updateAttributes({ taskId }),
  });

  // The content hole must exist even before the widget is addressable
  // (id-less clipboard instances, schema-only contexts): ProseMirror
  // requires a node's contentDOM to stay mounted at all times, and an
  // unmounted one detaches the draft from the document.
  if (!filePath || !basePath || blobId === null) {
    return (
      <NodeViewWrapper data-type="ai-prompt" data-interaction-widget="" className="not-prose my-1">
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }

  // The node as the document has it now: the face doesn't re-render for
  // every edit to the draft (see `facesDraftEdit`), so `props.node` can
  // be a few keystrokes old.
  const liveSize = (pos: number) =>
    props.editor.state.doc.nodeAt(pos)?.nodeSize ?? props.node.nodeSize;

  const removeNode = (options?: {
    insertSlash?: boolean;
    restoreParagraph?: boolean;
    restoreCaret?: boolean;
  }) => {
    if (options?.restoreCaret) {
      const pos = props.getPos();
      if (typeof pos !== "number") return;
      const { view } = props.editor;
      view.dispatch(deleteWidgetTr(view.state, pos, liveSize(pos)));
      props.editor.commands.focus(undefined, { scrollIntoView: false });
      return;
    }
    if (options?.restoreParagraph) {
      const pos = props.getPos();
      if (typeof pos !== "number") return;
      const { view } = props.editor;
      view.dispatch(removeToParagraphTr(view.state, pos, liveSize(pos)));
      props.editor.commands.focus(undefined, { scrollIntoView: false });
      return;
    }
    if (!options?.insertSlash) {
      props.deleteNode();
      return;
    }
    const pos = props.getPos();
    if (typeof pos !== "number") return;
    const { view } = props.editor;
    view.dispatch(revertToSlashTr(view.state, pos, liveSize(pos)));
    props.editor.commands.focus(undefined, { scrollIntoView: false });
  };

  return (
    // not-prose: the widget is chrome, not typography — keep the prose
    // styles of the surrounding document off it. The wrapper is NOT
    // contentEditable={false} any more: the draft inside it is real
    // document text, and each chrome subtree opts out for itself.
    <NodeViewWrapper
      data-type="ai-prompt"
      // Every interaction widget's, whatever its kind: what the app's
      // styles for the widget key on (styles.css, tiptap.css).
      data-interaction-widget=""
      data-blob-id={blobId}
      // Its controls are numbered here; the keys go on the node around it
      // (interactions.ts, rule 5).
      data-control-scope=""
      className="not-prose my-1"
    >
      <PromptBlob
        prompts={prompts}
        blobId={blobId}
        workspacePath={basePath}
        documentPath={filePath}
        editor={props.editor}
        getPos={props.getPos}
        summoned={Boolean(props.node.attrs.summoned)}
        reference={
          (props.node.attrs.reference as PromptReference | null) ?? null
        }
        // Removing the quote turns this into a regular widget: the
        // reference stops riding future sends, and `summoned` drops with
        // it so the dismiss gestures stop treating the node as a summon
        // (there is no selection left to hand the caret back to).
        clearReference={() =>
          props.updateAttributes({ reference: null, summoned: false })
        }
        removeNode={removeNode}
        draft={
          props.node.firstChild ? readDraftNode(props.node.firstChild) : ""
        }
        draftSlot={<NodeViewContent />}
      />
    </NodeViewWrapper>
  );
}

/**
 * Whether an update from `oldNode` to `newNode` renders the face. Typing
 * in the draft changes document text, which ProseMirror draws itself; a
 * render for it is a React commit per keystroke, and React walks the whole
 * editor's DOM before every commit (to save the focused contenteditable's
 * selection) — 30 ms of a keystroke in an 8,000-line document. So an edit
 * that leaves the attrs as they were renders only when the widget's state
 * reads the text itself. Whether the draft is empty is the draft's own
 * node view's to show (PromptDraftNode).
 */
function facesDraftEdit(
  prompts: PromptWidgetsApi,
  oldNode: PMNode,
  newNode: PMNode,
): boolean {
  return (
    !oldNode.sameMarkup(newNode) ||
    widgetCapabilities(prompts, newNode).liveDraft
  );
}

/**
 * The draft's renderer half: ProseMirror's own DOM for it, marked
 * `data-draft-empty` while it holds no text worth sending — what paints the
 * draft row's placeholder (styles.css). The mark lives here rather than on
 * the face because the face would have to render, a React commit, each
 * time the draft empties or fills.
 */
export const PromptDraftNode = PromptDraftNodeBase.extend({
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.dataset.type = "prompt-draft";
      const mark = (draft: PMNode) =>
        dom.toggleAttribute(
          "data-draft-empty",
          readDraftNode(draft).trim().length === 0,
        );
      mark(node);
      return {
        dom,
        contentDOM: dom,
        update: (next) => {
          if (next.type !== node.type) return false;
          mark(next);
          return true;
        },
        ignoreMutation: (mutation) =>
          mutation.type === "attributes" &&
          mutation.attributeName === "data-draft-empty",
      };
    };
  },
});

/**
 * The widget's renderer half. Deliberately host-free: the ProseMirror plugins
 * below (the keeper, the "/" summon, the mention suggestion) need nothing
 * from the application, and the node view is a React component — it reads the
 * host from context, the same way it already read the app's tab provider
 * before the extraction. The suggestion's two application-facing needs (the
 * workspace file search, and somewhere to render its popup) arrive through
 * mention-bridge.ts, whose service the document's mounted menu registers.
 */
export const AiPromptNode = AiPromptNodeBase.extend<AiPromptNodeOptions>({
  addOptions() {
    return { filePath: "", basePath: "", prompts: inertPromptWidgets() };
  },

  addNodeView() {
    const { prompts } = this.options;
    return reactNodeView(AiPromptNodeView, {
      update: ({ oldNode, newNode, updateProps }) => {
        if (facesDraftEdit(prompts, oldNode, newNode)) updateProps();
        return true;
      },
    });
  },

  onCreate() {
    // Documents open empty (new files) get the widget from the start, with
    // the caret already in its draft.
    if (!this.options.filePath) return;
    const caret = trailingParagraphTr(this.editor.state);
    if (caret) {
      this.editor.view.dispatch(
        caret
          .setMeta("addToHistory", false)
          .setMeta(UI_ONLY_TRANSACTION_META, true),
      );
    }
    const res = appendPromptTr(this.editor.state);
    if (!res) return;
    this.editor.view.dispatch(selectPromptDraftTr(res.tr, res.blobId));
  },

  /**
   * The composer's keys, delivered where ProseMirror actually routes them.
   *
   * Key events in a contenteditable target the editing host — the document's
   * `.ProseMirror` root — never the element under the caret, so a DOM
   * listener on the widget's own card cannot see them (the root is its
   * ancestor; bubbling goes the other way). An extension keymap is the
   * Tiptap-native path: it runs for a caret inside the draft, defers to the
   * mention popup (the React handler checks it) and to every other binding
   * by returning false.
   *
   * The actions live in the mounted PromptBlob (they need the store and the
   * host), reached through key-bridge.ts exactly like the mention popup is
   * reached through mention-bridge.ts.
   */
  addKeyboardShortcuts() {
    // Synced first: a key right after a click would otherwise be read
    // against the caret from before the click (the DOM selection reaches
    // the editor's state a moment later).
    const forward =
      (key: string, shiftKey = false) =>
      () => {
        syncSelectionFromDOM(this.editor);
        const draft = selectionDraft(this.editor.state);
        if (!draft) return false;
        return dispatchComposerKey(draft.blobId, { key, shiftKey });
      };
    const suggestionOwnsArrows = () =>
      Boolean(selectionDraft(this.editor.state)) &&
      mentionPopupHasResults(this.options.filePath);
    return {
      Enter: () =>
        forward("Enter")() ||
        enterSelectedWidget(this.editor, this.options.prompts),
      // A selected widget: refused when it can't be removed. Beside one:
      // selects it — the counterpart of Backspace from the line below.
      Delete: () => {
        syncSelectionFromDOM(this.editor);
        return (
          deleteRangeOverWidgets(this.editor) ||
          deleteSelectedWidget(this.editor, this.options.prompts) ||
          deleteIntoWidget(this.editor)
        );
      },
      // In a draft: the draft first, the whole document on a second press.
      "Mod-a": () => selectAllInDraft(this.editor),
      // Multi-line input: StarterKit's HardBreak binds these two combos
      // itself, but its command bails inside the draft's isolating node (see
      // insertDraftHardBreak) — so the draft handles them directly instead
      // of falling through to that dead default.
      "Shift-Enter": () => insertDraftHardBreak(this.editor),
      "Mod-Enter": () => insertDraftHardBreak(this.editor),
      Escape: forward("Escape"),
      // A fresh draft: between the pinned session and another (MET-327).
      // Anywhere else the key goes on to the list and table keymaps.
      Tab: forward("Tab"),
      // Plain Backspace, clamped like its Mod/Alt variants below: the
      // composer map gets its dismiss chance first (empty draft), then
      // the character/selection delete happens as a
      // ProseMirror transaction and the key is consumed. Left unhandled,
      // the browser edits the draft's DOM natively — and WebKit deleting
      // the draft's LAST character can mangle the editable island badly
      // enough that the re-parse drops the whole widget: the same failure
      // the Mod-Backspace comment describes, reachable from a plain
      // keypress. A mention chip stays with the Mention extension's own
      // Backspace (deleteTriggerWithBackspace turns it back into text).
      // The composer map first (an empty draft DISMISSES, dispatching its
      // own transaction — which is why it must run outside
      // commands.command: the command's tr is captured before the callback
      // runs, and dispatching that stale tr afterwards reverts the
      // removal).
      Backspace: () => {
        syncSelectionFromDOM(this.editor);
        if (deleteRangeOverWidgets(this.editor)) return true;
        if (forward("Backspace")()) return true;
        if (deleteSelectedWidget(this.editor, this.options.prompts)) return true;
        if (backspaceIntoWidget(this.editor)) return true;
        return this.editor.commands.command(({ state, tr }) => {
          const draft = selectionDraft(state);
          if (!draft) return false;
          const { selection } = state;
          if (!selection.empty) {
            tr.delete(selection.from, Math.min(selection.to, draft.to));
            return true;
          }
          const caret = selection.from;
          // Draft start: nothing to delete, but still consumed — an
          // unhandled press here reaches the browser's cross-boundary
          // native delete.
          if (caret <= draft.from) return true;
          if (selection.$from.nodeBefore?.type.name === PROMPT_MENTION_NAME) {
            return false;
          }
          tr.delete(caret - 1, caret);
          return true;
        });
      },
      // The "//" revert: a second "/" in an empty summoned draft turns the
      // widget back into a literal slash. Not consumed (draft has text, or
      // an unsummoned widget): falls through and types normally.
      "/": forward("/"),
      // Vertical traversal across the widget boundary, made explicit.
      // WebKit's native caret movement can cross from an adjacent paragraph
      // into the draft (an editable island fenced by contentEditable=false
      // chrome), but Chromium's cannot — the caret just sticks. Handling
      // both directions here makes the crossing deterministic on every
      // engine: one press in, one press out. The doc-start/doc-end cases
      // fall through (return false); a gap cursor that would land against
      // the widget there is carried back to text by gapBesideWidgetTr.
      //
      // An open mention popup owns vertical navigation — the same deferral
      // Enter/Escape get through the composer handler: while the popup has
      // rows, returning false hands the arrows to the suggestion plugin's
      // own onKeyDown (it runs after this keymap) so they step through the
      // list instead of carrying the caret out of the widget.
      //
      // A choice question's options come first: the composer map moves the
      // keys onto them, and back (see deriveChoiceKey).
      ArrowUp: () =>
        !suggestionOwnsArrows() &&
        (forward("ArrowUp")() ||
          arrowAcrossWidget(this.editor, this.options.prompts, -1)),
      ArrowDown: () =>
        !suggestionOwnsArrows() &&
        (forward("ArrowDown")() ||
          arrowAcrossWidget(this.editor, this.options.prompts, 1)),
      // Stepping through and picking a choice question's options; each
      // falls through to the draft when the keys aren't on them.
      ArrowLeft: forward("ArrowLeft"),
      ArrowRight: forward("ArrowRight"),
      Space: forward(" "),
      ...Object.fromEntries(
        ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => [
          digit,
          forward(digit),
        ]),
      ),
      // Delete-to-line-start. Inside a draft the composer map gets its
      // dismiss chance first (empty summoned draft), then the delete is
      // clamped to the draft's own start — and the key is ALWAYS consumed
      // there: no binding handles it (Tiptap's chain fails mid-text), so it
      // would otherwise fall through to the browser's native
      // deleteSoftLineBackward, whose "line" ignores node boundaries and
      // mangles the widget's DOM badly enough that the re-parse drops the
      // whole node.
      "Mod-Backspace": () => {
        syncSelectionFromDOM(this.editor);
        if (deleteRangeOverWidgets(this.editor)) return true;
        if (forward("Backspace")()) return true;
        return this.editor.commands.command(({ state, tr }) => {
          const draft = selectionDraft(state);
          if (!draft) return false;
          const { selection } = state;
          // Caret: delete back to the draft's start. Range: delete it,
          // clamped like plain Backspace (a drag can end past the draft).
          const from = selection.empty ? draft.from : selection.from;
          const to = Math.min(selection.to, draft.to);
          if (to > from) tr.delete(from, to);
          return true;
        });
      },
      // Word-delete, clamped the same way (native deleteWordBackward crosses
      // the boundary just like the soft-line variant). Empty summoned draft:
      // same dismiss as plain Backspace.
      "Alt-Backspace": () => {
        syncSelectionFromDOM(this.editor);
        if (deleteRangeOverWidgets(this.editor)) return true;
        if (forward("Backspace")()) return true;
        return this.editor.commands.command(({ state, tr }) => {
          const draft = selectionDraft(state);
          if (!draft) return false;
          const { selection } = state;
          if (!selection.empty) {
            tr.delete(selection.from, Math.min(selection.to, draft.to));
            return true;
          }
          const caret = selection.from;
          if (caret <= draft.from) return true;
          // 1:1 position math: draft content is flat (text | mention |
          // hardBreak), and every leaf serializes to one placeholder char.
          const text = state.doc.textBetween(
            draft.from,
            caret,
            "\ufffc",
            "\ufffc",
          );
          const kept = text.replace(/\s+$/u, "").replace(/\S+$/u, "");
          tr.delete(draft.from + kept.length, caret);
          return true;
        });
      },
      // macOS kill-line. Unclamped it deletes the paragraph AFTER the
      // widget from inside the draft; here it kills to the next hardBreak
      // (or eats one it is sitting on), never past the draft's end.
      "Ctrl-k": () => {
        return this.editor.commands.command(({ state, tr }) => {
          const draft = selectionDraft(state);
          if (!draft) return false;
          const { selection } = state;
          if (!selection.empty) {
            tr.delete(selection.from, selection.to);
            return true;
          }
          const caret = selection.from;
          if (caret >= draft.to) return true;
          const text = state.doc.textBetween(
            caret,
            draft.to,
            "\ufffc",
            (node) => (node.type.name === "hardBreak" ? "\n" : "\ufffc"),
          );
          const brk = text.indexOf("\n");
          const end =
            brk === -1 ? draft.to : brk === 0 ? caret + 1 : caret + brk;
          if (end > caret) tr.delete(caret, end);
          return true;
        });
      },
    };
  },

  addProseMirrorPlugins() {
    const { options } = this;
    return [
      // What each session changed in this document — the tracking and
      // its look are separate plugins on purpose. A bar is a way into its
      // session's review: clicking one pins the session there.
      ...(options.filePath
        ? [
            promptChangeTrackingPlugin(options.filePath, options.prompts.review),
            promptChangeGutterPlugin(options.filePath, options.prompts, (view, mark) => {
              options.prompts.pin(options.filePath!, mark.taskId);
              revealPromptChange(view, mark);
            }),
            promptSeatPlugin(options.filePath, options.prompts),
            promptInteractionsPlugin(options.prompts),
            promptRemovalsPlugin(options.prompts),
          ]
        : []),
      new Plugin({
        props: {
          // The "/" summon. Returning true consumes the keystroke.
          handleTextInput(view, _from, _to, text) {
            if (!options.filePath || text !== "/") return false;
            // Already in a draft: "/" is ordinary text there. (The revert
            // contract — a second "/" in an empty summoned draft — is the
            // composer key map's, in the widget's own chrome.)
            if (selectionDraft(view.state)) return false;
            // A non-empty selection: "/" summons a widget that REFERENCES
            // the selected text (inserted after its block, selection left
            // intact in the doc). Read from view.state.selection, not the
            // handler's from/to args — those describe the replacement
            // range. When the summon can't apply, fall through to typing
            // "/" normally (which replaces the selection, as before).
            if (!view.state.selection.empty) {
              const blobId = newPromptBlobInstanceId();
              const tr = selectionSummonTr(view.state, blobId);
              if (!tr) return false;
              view.dispatch(selectPromptDraftTr(tr, blobId));
              return true;
            }
            // Empty doc: the keeper widget is already there — "/" means
            // "give me the prompt", so move the caret into it instead of
            // inserting a second one (or a stray slash).
            if (
              !docHasRealContent(view.state.doc) &&
              docHasPromptNode(view.state.doc)
            ) {
              const existingId = findPromptNodeId(view.state.doc);
              if (existingId) {
                view.dispatch(selectPromptDraftTr(view.state.tr, existingId));
              }
              return true;
            }
            const blobId = newPromptBlobInstanceId();
            const tr = slashSummonTr(view.state, blobId);
            if (!tr) return false;
            view.dispatch(selectPromptDraftTr(tr, blobId));
            return true;
          },
        },
        appendTransaction(transactions, oldState, newState) {
          const gap = gapBesideWidgetTr(oldState, newState);
          if (gap) return gap;
          if (!options.filePath) return null;
          if (!transactions.some((tr) => tr.docChanged)) return null;
          // A widget that can't be removed goes back in first — before the
          // keeper, which would otherwise see a cleared document and add a
          // fresh composer beside it.
          const kept = restoreKeptWidgetsTr(
            transactions,
            oldState,
            newState,
            options.prompts,
          );
          if (kept) return kept;
          // Became-empty reinsert: no caret move — the user's cursor is in
          // the editor and must stay there.
          const keeper = appendPromptTr(newState)?.tr;
          if (keeper) return keeper;
          // A widget left as the document's last block (adopting a file that
          // holds only a persisted marker) needs a caret landing spot.
          const caret = trailingParagraphTr(newState);
          return caret
            ? caret
                .setMeta("addToHistory", false)
                .setMeta(UI_ONLY_TRANSACTION_META, true)
            : null;
        },
      }),
      // The "@" mention (files, and directives like `@model:`), scoped to
      // drafts. Registered here rather than
      // as a standalone extension so the scoping travels with the widget
      // that owns it: `allow` is the whole of it — outside a draft the
      // trigger never starts, so "@" stays ordinary prose everywhere else.
      Suggestion<MentionRow, MentionRow>({
        editor: this.editor,
        allow: ({ state, range }) =>
          Boolean(
            selectionDraft({
              selection: { $from: state.doc.resolve(range.from) },
            }),
          ),
        ...mentionSuggestion({
          // Directives offer what the caret's widget's own session does.
          search: (query) => {
            const draft = selectionDraft(this.editor.state);
            const taskId = draft
              ? options.prompts.get(draft.blobId).boundTaskId
              : null;
            return getMentionService(options.filePath)?.search(query, { taskId }) ?? [];
          },
          render: documentMenu(options.filePath),
        }),
      }),
    ];
  },
});
