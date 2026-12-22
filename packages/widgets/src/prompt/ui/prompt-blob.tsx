import {
  type CSSProperties,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useTranslation } from "react-i18next";
import {
  CornerDownLeft,
  FileText,
  Pencil,
  RotateCw,
  Square,
  TextQuote,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { Checkbox } from "@notefig/ui/checkbox";
import { OrbLoader } from "@notefig/ui/orb-loader";
import { VoiceWave } from "@notefig/ui/voice-wave";
import { cn } from "@notefig/ui/utils";
import { OpenInNewTabContextMenu } from "@notefig/ui/open-in-new-tab-item";
import { openIntentOf, type OpenIntent } from "@notefig/ui/open-intent";
import {
  sortEntriesChronologically,
  type AgentEntry,
  type AgentPermissionRequestRow,
  type AgentTaskRow,
  type AgentTurn,
  type WidgetResponse,
} from "@notefig/shared/agent";
import { draftToNode, readDraftNode } from "../composer/draft-text";
import { mentionPopupHasResults } from "../composer/mention-bridge";
import { hostIsMention } from "../composer/mention-suggestion";
import { registerComposerKeyHandler } from "../composer/key-bridge";
import { choiceChipClass, WidgetResponseView } from "./widget-response-view";
import { HeadingLine } from "./heading-line";
import { pickedChipClass } from "./choice-chip";
import { PermissionAsk } from "./permission-ask";
import { AnimatedHeight } from "./animated-height";
import type { PromptReview } from "../change-store";
import {
  usePromptChangeNavigation,
  type PromptChangeNavigation,
} from "../change-navigator";
import { SeatControls, SeatProvider, type Seat } from "./seat-controls";
import { glideTo } from "../../widget-jump";
import { usePromptWidgetHost } from "../host-context";
import type { PromptWidgetHost } from "../host";
import {
  docHasRealContent,
  findPromptNodePos,
  promptDraftRange,
  selectionDraft,
} from "../doc-helpers";
import type { PromptReference } from "../doc-helpers";
import { basename } from "../basename";
import { SessionTag, type SessionMark } from "./session-button";
import type { SessionStatus } from "./session-status";
import { SessionPicker, useTargetHarnessId } from "./session-picker";
import { draftClosed, type PromptWidget, type PromptWidgetsApi } from "../widgets-service";
import { takeBackSend, type InteractionKind, type InteractionSend } from "../interaction-kind";
import { ControlButton, ControlKey } from "../../block-controls/control-button";
import { CONTROL_ATTRIBUTE, type ControlFamily } from "../../block-controls/controls";
import { Kbd } from "@notefig/ui/kbd";
import {
  capabilitiesOf,
  phaseOf,
  type WidgetCapabilities,
} from "../machine";
import {
  compactsRound,
  deriveActiveToolLine,
  deriveLatestAssistantLine,
  deriveQueuePosition,
  deriveWidgetResponse,
  deriveComposerKeyAction,
  type ComposerKeyAction,
  widgetPromptTarget,
  blobCardClass,
  referenceRemovalArmed,
  takesTyping,
  composeChoiceAnswer,
  deriveChoiceKey,
  deriveSessionActivity,
  newerPromptCount,
  type BlobPhase,
  type RoundOutcome,
  type SessionActivity,
} from "../state";

/** What the face reads off a widget's record: the prompt it last sent. */
export type PromptBlobRecord = Pick<PromptWidget, "lastSentPrompt">;

/**
 * Where this widget instance sits in the document, and the three ways it may
 * write back to its node. Handed down by the node view — distinct from
 * PromptWidgetHost, which is how the widget reaches the application.
 */
interface PromptBlobPlacement {
  /** Every prompt widget's state; this one is `blobId`'s. */
  prompts: PromptWidgetsApi;
  /** This widget instance's identity (the node's blobId attr) — the
   *  service key. Documents can hold several widgets; the path is not
   *  identity. */
  blobId: string;
  workspacePath: string;
  documentPath: string;
  editor: Editor;
  /** The node view's live position getter — read at send() time and handed
   *  to the host's dispatchPrompt, which anchors the widget-context
   *  resource to where in the document the prompt was sent from. */
  getPos?: () => number | undefined;
  /** True when this instance was summoned by typing "/" — arms the
   *  revert-to-"/" contract (Esc / second "/" in the empty composer). */
  summoned?: boolean;
  /** The selection this widget was summoned over (the node's reference
   *  attr), frozen at capture. Redirects the summon's dismiss gestures to
   *  plain removal — there is no "/" or paragraph to restore — and renders
   *  as the quoted line above the composer. */
  reference?: PromptReference | null;
  /** Drop the captured reference from the node (the chip's ✕): the widget
   *  becomes a regular one — future sends carry no reference and the
   *  summon dismiss gestures disarm. Provided by the node view. */
  clearReference?: () => void;
  /** Remove this widget's document node; insertSlash leaves a literal "/"
   *  in its place, restoreParagraph leaves a plain empty paragraph (the
   *  Backspace-dismiss path), restoreCaret deletes outright and lands the
   *  caret at the end of the block above (the selection-summon dismiss).
   *  Provided by the node view (getPos/deleteNode). */
  removeNode?: (options?: {
    insertSlash?: boolean;
    restoreParagraph?: boolean;
    restoreCaret?: boolean;
  }) => void;
  /** The draft's current text, read off the node by the view. */
  draft?: string;
  /** The widget's content hole — the draft the user types, as document
   *  content. ProseMirror requires a node's contentDOM to stay mounted, so
   *  this element is rendered exactly once and never moves between parents;
   *  the phase decides how the row around it is dressed, not whether it is
   *  there. */
  draftSlot?: React.ReactNode;
  /** The kind of interaction widget this is, when it isn't the prompt
   *  widget itself (../interaction-kind.ts): its head, and what its sends
   *  carry. Absent, the widget is the prompt widget. */
  kind?: InteractionKind;
}

/**
 * Reading and writing a widget's draft, which lives in the document rather
 * than in a store: the draft is `aiPrompt > promptDraft`, so "set the
 * composer text" is a ranged replace and "focus the composer" is a
 * selection.
 *
 * Every read goes through the live document at call time, the same
 * discipline the rest of these actions already follow — a widget can be
 * moved, adopted, or re-parsed between a render and a callback firing.
 */
function useDraftIO(
  prompts: PromptWidgetsApi,
  editor: Editor,
  blobId: string,
  workspacePath: string,
) {
  const host = usePromptWidgetHost();
  return useMemo(() => {
    const range = () => promptDraftRange(editor.state.doc, blobId);
    const read = () => {
      const found = range();
      return found ? readDraftNode(found.node) : "";
    };
    /** Replace the draft's text, caret at the end. Not autosave-exempt and
     *  not history-exempt: it is an ordinary document edit, which is the
     *  whole point of the draft living here. */
    const write = (text: string) => {
      const found = range();
      if (!found) return;
      const taskId = prompts.get(blobId).boundTaskId;
      const isPath = hostIsMention(host, { workspacePath, taskId });
      const tr = editor.state.tr.replaceWith(
        found.from,
        found.to,
        editor.state.schema.nodeFromJSON(draftToNode(isPath, text)).content,
      );
      const after = promptDraftRange(tr.doc, blobId);
      if (after) tr.setSelection(TextSelection.create(tr.doc, after.to));
      editor.view.dispatch(tr);
    };
    /** True while the caret is in THIS widget's draft — the guard the key
     *  map and the chrome's active styling share. */
    const holdsCaret = () => selectionDraft(editor.state)?.blobId === blobId;
    /** Caret to the end of the draft and focus to the document, without
     *  moving the viewport: the widget is already in front of the user. */
    const focus = () => {
      const found = range();
      if (!found) return;
      editor
        .chain()
        .focus(undefined, { scrollIntoView: false })
        .setTextSelection(found.to)
        .run();
    };
    /** Caret out of the draft, to the text after the widget, when it is
     *  there — focus is left where it is. */
    const leave = () => {
      if (!holdsCaret()) return;
      const pos = findPromptNodePos(editor.state.doc, blobId);
      const node = pos === null ? null : editor.state.doc.nodeAt(pos);
      if (pos === null || !node) return;
      const $after = editor.state.doc.resolve(pos + node.nodeSize);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.near($after, 1)),
      );
    };
    return { read, write, holdsCaret, focus, leave };
  }, [prompts, editor, blobId, host, workspacePath]);
}

export type DraftIO = ReturnType<typeof useDraftIO>;

/**
 * Where this widget's next prompt goes.
 *
 * A widget restored from the document (MET-163) already belongs to a
 * session, and prompting it must continue that conversation — persisting the
 * binding is pointless if the next prompt opens a new session instead. The
 * workspace's shared session is the entry point only for a widget that has
 * never been sent, or whose session is gone for good.
 *
 * Safe against the phases that look similar: Edit and Escape-cancel unbind
 * the task outright, so a prompt the user pulled back and re-sent is not
 * silently re-targeted at the old session.
 */
export async function resolvePromptTarget(
  host: PromptWidgetHost,
  bound: string | null,
  workspacePath: string,
): Promise<string> {
  if (bound && (await host.isTaskReachable(bound))) return bound;
  return host.startOrGetSharedSession(workspacePath);
}

/**
 * The live rows behind one widget's bound round, for what the card shows
 * from the transcript. Sentinel ids keep the queries unconditional: an
 * unbound widget still runs them, matching nothing. The phase is not
 * derived here — it is the service's state.
 */
function usePromptBlobRound({
  boundTurnId,
  boundTaskId,
}: {
  boundTurnId: string | null;
  boundTaskId: string | null;
}) {
  const host = usePromptWidgetHost();
  const { turn, task, entries, taskTurns, pendingPermissions } = host.useRound({
    turnId: boundTurnId,
    taskId: boundTaskId,
  });
  const sortedEntries = useMemo(
    () => sortEntriesChronologically(entries),
    [entries],
  );
  return {
    turn,
    task,
    sortedEntries,
    taskTurns,
    pendingPermissions,
  };
}

/**
 * Everything the card shows besides its state. A settled round's face — the
 * answer, the summary, the error, the files it touched — is its stored
 * outcome (MET-251), the same live or after a restart. Only what a working
 * agent is doing right now comes from the transcript: the live tool line,
 * the assistant teaser, the queue position, and an answer it gave before
 * it finished (MET-308).
 */
function usePromptBlobDisplay({
  review,
  phase,
  widget,
  sortedEntries,
  taskTurns,
  task,
  pendingPermission,
}: {
  review: PromptReview;
  phase: BlobPhase;
  widget: PromptWidget;
  sortedEntries: AgentEntry[];
  taskTurns: AgentTurn[];
  /** The bound session: its changes are drawn in its color. */
  task: AgentTaskRow | undefined;
  pendingPermission: boolean;
}): PromptBlobDisplay {
  const { t } = useTranslation();
  const running = phase === "running";
  const compacting = running && compactsRound(task, widget.boundTurnId);
  const rawActiveToolLine = running ? deriveActiveToolLine(sortedEntries) : null;
  const toolLine = useDebouncedActiveToolLine(rawActiveToolLine);
  // A compaction says so on the status row, and leaves nothing once done.
  const activeToolLine = compacting ? t("promptBlobCompacting") : toolLine;
  const outcome = outcomeDisplay(
    widget.outcome,
    widget.state.name === "settled" && widget.state.outcome === "cancelled",
  );
  return {
    ...outcome,
    widgetResponse:
      running || phase === "needs-permission"
        ? deriveWidgetResponse(sortedEntries)
        : outcome.widgetResponse,
    activeToolLine,
    // The live teaser under the status line.
    assistantTeaser:
      running && !compacting ? deriveLatestAssistantLine(sortedEntries) : null,
    queueAhead: queuePosition(phase, taskTurns, widget.boundTurnId),
    changes: usePromptChangeNavigation(review, widget.boundTaskId, task?.colorSlot),
    sessionActivity: deriveSessionActivity({
      task,
      taskTurns,
      pendingPermission,
      ownTurnId: widget.boundTurnId,
    }),
    newerCount: newerPromptCount(task, widget.ordinal),
  };
}

/** A settled round's face: what the round left behind. */
export type OutcomeDisplay = {
  touchedFiles: string[];
  widgetResponse: WidgetResponse | null;
  /** The last assistant line: the fallback when there is no answer. */
  summary: string | null;
  /** The round was stopped. */
  cancelled: boolean;
  /** Why the round failed. */
  errorMessage: string | null;
};

/** The one way an outcome becomes the settled face — the app's widgets
 *  from their recorded rounds, the site's demo from its scripted one. */
export function outcomeDisplay(
  outcome: RoundOutcome | null,
  cancelled: boolean,
): OutcomeDisplay {
  return {
    touchedFiles: outcome?.touchedFiles ?? [],
    widgetResponse: outcome?.response ?? null,
    summary: outcome?.summary ?? null,
    cancelled,
    errorMessage: outcome?.error ?? null,
  };
}



function queuePosition(
  phase: BlobPhase,
  taskTurns: AgentTurn[],
  boundTurnId: string | null,
): number {
  return phase === "queued" && boundTurnId
    ? deriveQueuePosition(taskTurns, boundTurnId)
    : 0;
}

/**
 * Escape anywhere stops this widget's agent (MET-248). A global hotkey, not
 * a card-level keydown: once a prompt is sent the caret is usually back in
 * the document, where no element inside the widget hears the key. Among the
 * mounted widgets (the dock unmounts unselected tabs; split panes each
 * mount theirs) the one holding the newest turn acts.
 */
function useInFlightEscape({
  prompts,
  blobId,
  stoppable,
  stop,
}: {
  prompts: PromptWidgetsApi;
  blobId: string;
  stoppable: boolean;
  stop: () => void;
}) {
  useEffect(() => prompts.claimEscape(blobId), [prompts, blobId]);
  useHotkey(
    "Escape",
    (event) => {
      // A layer that consumed the key (dialog/menu dismissal) wins.
      if (event.defaultPrevented) return;
      if (!prompts.isNewestStoppable(blobId)) return;
      stop();
      // Consumed: the key did its one job, nothing behind it acts too.
      event.preventDefault();
    },
    // 'allow': several widgets can legitimately hold this registration;
    // the newest turn decides which one acts. preventDefault: false — the
    // library's default calls preventDefault() BEFORE this callback, which
    // the defaultPrevented check above would then read as another layer
    // having consumed the key, and the widget would never stop.
    { enabled: stoppable, conflictBehavior: "allow", preventDefault: false },
  );
}

/**
 * Who holds the caret: the composer's focus channels in, and the hand-off
 * back out to the document.
 */
function usePromptBlobFocus({
  blobId,
  editor,
  documentPath,
  getPos,
  draftIO,
}: {
  blobId: string;
  editor: Editor;
  documentPath: string;
  getPos?: () => number | undefined;
  draftIO: DraftIO;
}) {
  const host = usePromptWidgetHost();

  // The keeper's "active by default on new documents" rule. `onCreate` put
  // the caret in this widget's draft before the node view mounted, which is
  // why the claim is made from here rather than from the tab layout's own
  // mount intent — by then there was no widget to notice. What is left is
  // the focus half. It is an AMBIENT claim: a document can open under the
  // user's hands for reasons that are not theirs (a project landing in its
  // scratchpad while they rename a file in the tree), and yanking focus
  // out of a text entry they are typing in is never right. The arbiter
  // keeps the intent alive until the entry closes — the create-file field
  // is gone by the time its file's document mounts — so the composer still
  // ends up focused on a genuinely new document.
  const claimed = useRef(false);
  useEffect(() => {
    if (claimed.current) return;
    claimed.current = true;
    if (docHasRealContent(editor.state.doc)) return;
    // Not when the doc merely BECAME empty (select-all + delete): the
    // keeper reinsert remounts this widget while the user's caret is in the
    // editor, and it must stay there.
    if (!draftIO.holdsCaret() || editor.view.hasFocus()) return;
    host.focusDocument(documentPath, {
      reason: "empty-doc-prompt",
      steal: false,
    });
  }, [host, documentPath, editor, draftIO]);

  // Escape back to the document: the caret is already in this editor, so
  // "hand focus back" is just a selection move to the position after the
  // widget — no arbiter intent, no caret-placement hint, nothing to race.
  // That collapse is the point of the draft being document content.
  return useCallback(() => {
    const pos = getPos?.() ?? findPromptNodePos(editor.state.doc, blobId);
    if (pos === null || pos === undefined) return;
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    // TextSelection.near, not the raw boundary position: pos + nodeSize is a
    // doc-level gap between nodes, and a TextSelection created there cannot
    // be represented by a DOM caret — the browser keeps typing into the
    // draft. `near` snaps forward into the next textblock.
    const $after = editor.state.doc.resolve(pos + node.nodeSize);
    editor
      .chain()
      .focus(undefined, { scrollIntoView: false })
      .setTextSelection(TextSelection.near($after, 1).from)
      .run();
  }, [editor, blobId, getPos]);
}

/**
 * The composer key map, registered with the extension's key bridge.
 *
 * `deriveComposerKeyAction` is unchanged — only its delivery moved. It
 * cannot be a DOM listener on the widget's own element: key events in a
 * contenteditable target the editing host — the document's `.ProseMirror`
 * root, an ANCESTOR of the card — so a bubbling listener here never fires.
 * The extension's `addKeyboardShortcuts` (node-view.tsx) is where
 * ProseMirror actually routes keys for a caret inside the draft; it resolves
 * the draft under the selection and forwards through key-bridge.ts to this
 * handler.
 *
 * One guard: an open mention popup owns Enter/Escape — but only while it
 * has rows to offer. "Caret in THIS draft" is the extension's dispatch
 * condition, so it needs no re-check here.
 */
function useComposerKeys({
  blobId,
  editor,
  documentPath,
  draftIO,
  capabilities,
  composing,
  actions,
  choiceKey,
  kindKey,
  toggleAim,
}: {
  blobId: string;
  editor: Editor;
  documentPath: string;
  draftIO: DraftIO;
  capabilities: WidgetCapabilities;
  /** A fresh prompt, as opposed to a reply under a settled round. */
  composing: boolean;
  actions: Pick<
    PromptBlobFaceActions,
    | "send"
    | "sendFollowUp"
    | "stop"
    | "escapeToEditor"
    | "revertToSlash"
    | "backspaceDismiss"
  >;
  /** A choice question's options take the keys first (useChoiceAnswer). */
  choiceKey: ChoiceAnswer["onKey"];
  /** A kind's own keys come before the engine's (its fields). */
  kindKey?: (key: string, draft: string) => boolean;
  /** Tab in a fresh draft: between the pinned session and another; null
   *  when there is no choice to make. */
  toggleAim: (() => void) | null;
}) {
  const latest = useRef({ draftIO, capabilities, composing, actions, choiceKey, kindKey, toggleAim });
  latest.current = { draftIO, capabilities, composing, actions, choiceKey, kindKey, toggleAim };

  useEffect(
    () =>
      registerComposerKeyHandler(blobId, (input) => {
        if (mentionPopupHasResults(documentPath)) return false;
        const { draftIO: io, capabilities: can, composing: fresh, actions: live } =
          latest.current;
        // Read the draft off the live document, per useDraftIO's own
        // discipline — the render snapshot can trail the document, and a
        // stale "empty" here would dismiss the widget on the very keypress
        // meant to delete the last character.
        const text = io.read();
        if (kindTakesKey(editor, input.key, text, latest.current.kindKey)) return true;
        if (input.key === "Tab" && !input.shiftKey && fresh && latest.current.toggleAim) {
          latest.current.toggleAim();
          return true;
        }
        const choice = latest.current.choiceKey(input.key, text);
        if (choice !== null) return choice;
        const action = deriveComposerKeyAction({
          key: input.key,
          shiftKey: input.shiftKey,
          draftEmpty: text.trim().length === 0,
          // Reverting to "/" belongs to a summoned widget that has never
          // been sent; Backspace-dismiss to a fresh composer. A reply row
          // (a widget showing its round) gets neither, and nothing while
          // the agent works.
          canRevert: can.escape === "revert" && live.revertToSlash !== undefined,
          canDismiss: fresh && live.backspaceDismiss !== undefined,
          inFlight: can.escape === "stop",
        });
        if (action.type === "none") return false;
        runComposerKey(action, can.fieldEditable && (fresh ? live.send : live.sendFollowUp), live);
        return true;
      }),
    [blobId, documentPath, editor],
  );
}

/** Whether a kind takes a key in its draft. An arrow is the kind's only
 *  from the draft's edge: inside a longer draft it moves the caret line by
 *  line, as ever. */
function kindTakesKey(
  editor: Editor,
  key: string,
  text: string,
  kindKey: ((key: string, draft: string) => boolean) | undefined,
): boolean {
  if (!kindKey) return false;
  const vertical = key === "ArrowUp" ? "up" : key === "ArrowDown" ? "down" : null;
  if (vertical && !editor.view.endOfTextblock(vertical)) return false;
  return kindKey(key, text);
}

/** Carry out a composer key. `send` is how this widget sends now, false
 *  when its field takes nothing. */
function runComposerKey(
  action: Exclude<ComposerKeyAction, { type: "none" }>,
  send: false | (() => Promise<void> | void),
  actions: Pick<
    PromptBlobFaceActions,
    "stop" | "revertToSlash" | "backspaceDismiss" | "escapeToEditor"
  >,
): void {
  switch (action.type) {
    case "send":
      if (send) void send();
      return;
    case "cancel":
      return actions.stop();
    case "revert":
      return actions.revertToSlash?.();
    case "backspaceDismiss":
      return actions.backspaceDismiss?.();
    case "escape":
      return actions.escapeToEditor();
  }
}

/** The options a choice question offers, and what the user has picked. */
export type ChoiceDisplay = {
  options: string[];
  multiple: boolean;
  picked: string[];
  /** The option the keys are on; null while they are in the field. */
  focused: number | null;
};

/** What the face renders besides its state. */
interface PromptBlobDisplay extends OutcomeDisplay {
  /** The open choice question's options; null when none is asked. */
  choice?: ChoiceDisplay | null;
  /** The oldest permission request the agent waits on, and how many wait. */
  permission?: { request: AgentPermissionRequestRow; pending: number } | null;
  activeToolLine: string | null;
  assistantTeaser: string | null;
  queueAhead: number;
  /** The session's changes: per document, and whether they are shown. */
  changes: PromptChangeNavigation;
  /** What the bound session is doing apart from this round (MET-284).
   *  Absent for a face with no session behind it (the marketing demo). */
  sessionActivity?: SessionActivity;
  /** Prompts the session was sent after this round. */
  newerCount?: number;
}

/** Everything the face can do. Grouped so the container hands over one
 *  object instead of a dozen callbacks. */
interface PromptBlobFaceActions {
  send: () => Promise<void> | void;
  sendFollowUp: () => Promise<void> | void;
  /** A choice option clicked: a single choice sends it, a multiple one
   *  toggles it. */
  pickOption?: (option: string) => void;
  /** A permission request answered with one of its options. */
  answerPermission?: (requestId: string, optionId: string) => void;
  /** The session's permissions set to auto from its ask. */
  autoApprove?: () => void;
  /** Absent for a kind (../interaction-kind.ts): nothing to pull back. */
  editPrompt?: () => void;
  /** A kind's send from its Head (../interaction-kind.ts). */
  sendKind?: (make: (draft: string) => InteractionSend | null) => Promise<void>;
  retry?: () => void;
  stop: () => void;
  dismiss: () => void;
  // Only armed when the node view supplied removeNode (the "/" contract).
  revertToSlash?: () => void;
  backspaceDismiss?: () => void;
  escapeToEditor: () => void;
  /** Point this widget at a different session (the composer's picker). */
  rebindSession: (taskId: string) => void;
  /** Point this widget at a new session on `harnessId`, started on send
   *  (the composer's picker). */
  newSession: (harnessId: string) => void;
  openBoundChat?: (intent?: OpenIntent) => void;
  /** Open a touched document in a tab. */
  openFile: (path: string, intent?: OpenIntent) => void;
  openAgentTab: (taskId: string, intent?: OpenIntent) => void;
}

/**
 * The four faces of a prompt that has been sent and hasn't finished: the
 * same status row, differing in what it says and what it hangs underneath.
 * Rendering nothing for every other phase keeps the branch in one place
 * rather than spread across the parent's JSX.
 */
function SentFace({
  phase,
  record,
  draft,
  task,
  display,
  actions,
}: {
  phase: BlobPhase;
  record: PromptBlobRecord;
  /** The live draft, still in the document while the send is in flight. */
  draft: string;
  task: AgentTaskRow | undefined;
  display: PromptBlobDisplay;
  actions: PromptBlobFaceActions;
}) {
  const { t } = useTranslation();
  const { slots } = usePromptWidgetHost();

  if (phase === "sending") return <StatusRow shimmer prompt={draft} />;

  if (phase === "queued") {
    return (
      <StatusRow
        label={
          display.queueAhead > 0
            ? t("promptBlobQueuedAhead", { count: display.queueAhead })
            : t("promptBlobQueued")
        }
        prompt={record.lastSentPrompt}
        onEdit={actions.editPrompt}
        onStop={actions.stop}
        stopLabel={t("agentRemoveFromQueue")}
        session={task}
        sessionStatus={sessionStatusOf(display)}
        onOpenChat={actions.openBoundChat}
      />
    );
  }

  if (phase === "running" || phase === "needs-permission") {
    return (
      <RunningFace
        phase={phase}
        record={record}
        task={task}
        display={display}
        actions={actions}
      />
    );
  }

  // The task row is what AuthCard reads; without it there is nothing to
  // sign in to.
  if (phase === "needs-auth" && task) {
    return (
      <div className="flex flex-col">
        <StatusRow
          label={t("agentSignInRequired")}
          prompt={record.lastSentPrompt}
          onEdit={actions.editPrompt}
          onStop={actions.stop}
          stopLabel={t("agentStop")}
          session={task}
        sessionStatus={sessionStatusOf(display)}
          onOpenChat={actions.openBoundChat}
        />
        <div className="px-2.5 pb-2">
          <slots.AuthCard task={task} />
        </div>
      </div>
    );
  }

  return null;
}

/** The in-flight card: the shimmer status row and — while the agent waits
 *  on a permission — the permission card under it. Once the agent has
 *  answered and works on, the row becomes the answer's heading, laid out
 *  as the done card lays it out: the orb where the harness mark will sit,
 *  the live status where Done will, so settling swaps the heading's
 *  contents and leaves the answer where it is. */
function RunningFace({
  phase,
  record,
  task,
  display,
  actions,
}: {
  phase: BlobPhase;
  record: PromptBlobRecord;
  task: AgentTaskRow | undefined;
  display: PromptBlobDisplay;
  actions: PromptBlobFaceActions;
}) {
  const { t } = useTranslation();
  const { permission } = display;
  const answer = actions.answerPermission;
  const autoApprove = actions.autoApprove;
  const controls = {
    onEdit: actions.editPrompt,
    onStop: actions.stop,
    stopLabel: t("agentStop"),
    session: task,
    sessionStatus: sessionStatusOf(display),
    onOpenChat: actions.openBoundChat,
  };
  return (
    <div className="flex flex-col">
      {display.widgetResponse ? (
        <WidgetResponseView
          response={display.widgetResponse}
          mark={<OrbLoader state="connecting" className="text-muted-foreground" />}
          heading={
            // One line, so the heading keeps the done card's height.
            <HeadingLine className={display.activeToolLine ? "shimmer" : undefined}>
              {display.activeToolLine ??
                display.assistantTeaser ??
                record.lastSentPrompt}
            </HeadingLine>
          }
          actions={<StatusControls {...controls} />}
        />
      ) : (
        <StatusRow
          // No filler label: the tool-activity line exists only while a tool
          // is actually in flight — the spinner alone carries "working", and
          // a permanent "Working…" line just pads the row (Parsa's spacing
          // complaint).
          label={display.activeToolLine ?? undefined}
          shimmer
          prompt={record.lastSentPrompt}
          teaser={display.assistantTeaser ?? undefined}
          {...controls}
        />
      )}
      {phase === "needs-permission" && permission && answer && autoApprove && (
        <div className="px-2.5 pb-2">
          <PermissionAsk
            {...permission}
            onAnswer={(optionId) => answer(permission.request.id, optionId)}
            onAuto={autoApprove}
            controls
          />
        </div>
      )}
    </div>
  );
}

/**
 * The widget's face: given a phase and the state behind it, which card to
 * show. Purely presentational — every hook, subscription and side effect
 * lives in PromptBlob, so this is the part that can be rendered in a test
 * with plain objects.
 */
/**
 * The widget claims its pointer events wholesale: ProseMirror must not turn
 * clicks on its controls into node selections, and the editor's
 * gutter-click focus handler must not grab them either. The draft is the
 * exception — it is document text, and a click there has to place a caret
 * like any other.
 */
function claimWidgetPointerEvents(event: React.MouseEvent): void {
  if (
    event.target instanceof Element &&
    event.target.closest("[data-prompt-draft]")
  ) {
    return;
  }
  event.stopPropagation();
}

export function PromptBlobFace({
  phase,
  record,
  task,
  boundTaskId,
  workspacePath,
  documentPath,
  trustName,
  confirmTrust,
  isSending,
  display,
  draft,
  draftIO,
  draftSlot,
  reference,
  clearReference,
  kind,
  actions,
  rules,
}: {
  phase: BlobPhase;
  record: PromptBlobRecord;
  task: AgentTaskRow | undefined;
  boundTaskId: string | null;
  workspacePath: string;
  documentPath: string;
  trustName: string;
  confirmTrust: boolean;
  isSending: boolean;
  display: PromptBlobDisplay;
  draft: string;
  draftIO: DraftIO;
  draftSlot?: React.ReactNode;
  reference?: PromptReference | null;
  clearReference?: () => void;
  /** The kind this widget is, when it isn't the prompt widget. */
  kind?: InteractionKind;
  actions: PromptBlobFaceActions;
  /** What the widget allows now. Absent for a face with no widget behind
   *  it (the marketing demo, tests): read off the phase. */
  rules?: FaceRules;
}) {
  const response = display.widgetResponse?.kind;
  return (
    <FaceFrame
      phase={phase}
      response={response}
      refusedAt={rules?.removalRefusedAt ?? null}
    >
      <AnimatedHeight>
        <div
          data-seat-card=""
          className={cn(
            "rounded-lg border",
            blobCardClass(phase, response === "issue"),
          )}
        >
          {/* Everything above the draft row is chrome, and chrome inside a
              node view must be contentEditable={false} — the same rule
              BlobNodeView follows. It is not cosmetic: without it the whole
              card is part of the document's editing host, so the browser
              spellchecks the agent's transcript, computes visible positions
              through every button, and will happily park a caret in a
              status line. The draft below is the one editable island. */}
          <div contentEditable={false}>
            <CardTop
              kind={kind}
              phase={phase}
              task={task}
              workspacePath={workspacePath}
              boundTaskId={boundTaskId}
              display={display}
              actions={actions}
              reference={reference}
              clearReference={clearReference}
            />
            <SentFace
              phase={phase}
              record={record}
              draft={draft}
              task={task}
              display={display}
              actions={actions}
            />

            <SettledState
              mark={
                <HarnessMark
                  task={task}
                  workspacePath={workspacePath}
                  boundTaskId={boundTaskId}
                />
              }
              phase={phase}
              display={display}
              task={task}
              boundTaskId={boundTaskId}
              documentPath={documentPath}
              actions={actions}
            />
            <RemovalRefusedHint shown={rules?.removalRefused === true} />
          </div>

          <DraftRow
            phase={phase}
            kind={kind}
            editable={rules?.fieldEditable}
            draftSlot={draftSlot}
            confirmTrust={confirmTrust}
            trustName={trustName}
            workspacePath={workspacePath}
            boundTaskId={boundTaskId}
            onSelectSession={actions.rebindSession}
            onNewSession={actions.newSession}
            focusComposer={draftIO.focus}
          />
        </div>
      </AnimatedHeight>
    </FaceFrame>
  );
}

/** What a face's widget allows now. */
interface FaceRules {
  /** The draft takes typing (the widget's `fieldEditable`). */
  fieldEditable: boolean;
  /** A delete was just refused: say how to remove it. */
  removalRefused: boolean;
  /** When the last delete was refused: each one shakes the face. */
  removalRefusedAt: number | null;
}

/** The card's first row: a kind's head, or the prompt widget's quoted
 *  selection. */
function CardTop({
  kind,
  reference,
  clearReference,
  ...head
}: Omit<Parameters<typeof KindHead>[0], "kind"> & {
  kind?: InteractionKind;
  reference?: PromptReference | null;
  clearReference?: () => void;
}) {
  if (kind) return <KindHead kind={kind} {...head} />;
  return <ReferenceLine reference={reference} phase={head.phase} onRemove={clearReference} />;
}

/**
 * A kind's head (../interaction-kind.ts), handed the heading row every
 * face of the widget draws (the harness mark, the session's tag, ✕), and
 * its way to send.
 */
function KindHead({
  kind,
  phase,
  task,
  workspacePath,
  boundTaskId,
  display,
  actions,
}: {
  kind: InteractionKind;
  phase: BlobPhase;
  task: AgentTaskRow | undefined;
  workspacePath: string;
  boundTaskId: string | null;
  display: PromptBlobDisplay;
  actions: PromptBlobFaceActions;
}) {
  const sessionId = boundTaskId ?? kind.taskId;
  const heading = (content: React.ReactNode) => (
    <WidgetResponseView
      response={null}
      mark={<HarnessMark task={task} workspacePath={workspacePath} boundTaskId={sessionId} />}
      heading={content}
      actions={
        <DismissControls
          session={task}
          sessionStatus={sessionStatusOf(display)}
          onOpenChat={(intent) => actions.openAgentTab(sessionId, intent)}
          onDismiss={actions.dismiss}
        />
      }
    />
  );
  return kind.head({
    phase,
    waiting: kind.waiting,
    live: kind.live,
    heading,
    send: (make) => void actions.sendKind?.(make),
  });
}

/** The quoted selection a widget was summoned over, when there is one. */
function ReferenceLine({
  reference,
  phase,
  onRemove,
}: {
  reference: PromptReference | null | undefined;
  phase: BlobPhase;
  onRemove?: () => void;
}) {
  if (!reference) return null;
  return <ReferenceChip text={reference.text} phase={phase} onRemove={onRemove} />;
}

/** The face's outer element: pointer ownership, the inspection hooks, and
 *  the refusal's shake. */
function FaceFrame({
  phase,
  response,
  refusedAt,
  children,
}: {
  phase: BlobPhase;
  response: string | undefined;
  refusedAt: number | null;
  children: React.ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  useShakeOn(frame, refusedAt);
  return (
    <div
      ref={frame}
      onMouseDown={claimWidgetPointerEvents}
      className="relative w-full"
      // Test/inspection hook: the widget's phase-machine state.
      data-blob-phase={phase}
      data-blob-response={response}
    >
      {children}
    </div>
  );
}

/** A quick shake each time `at` moves on — every refused attempt, not
 *  just the first in a row (a CSS animation keyed to an attribute that's
 *  already set wouldn't replay). Still under reduced motion. */
function useShakeOn(
  element: React.RefObject<HTMLElement | null>,
  at: number | null,
): void {
  useEffect(() => {
    const node = element.current;
    // A refusal from before this mount isn't news.
    if (at === null || !node || Date.now() - at > 500) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    if (typeof node.animate !== "function") return;
    const shake = node.animate(
      [
        { transform: "translateX(0)" },
        { transform: "translateX(-3px)" },
        { transform: "translateX(3px)" },
        { transform: "translateX(0)" },
      ],
      { duration: 150, easing: "ease-in-out" },
    );
    return () => shake.cancel();
  }, [element, at]);
}

/** Why a delete just did nothing. */
function RemovalRefusedHint({ shown }: { shown: boolean }) {
  const { t } = useTranslation();
  if (!shown) return null;
  return (
    <p
      role="status"
      className="px-2.5 pb-1.5 text-[0.6875rem] text-muted-foreground"
    >
      {t("promptBlobStopToRemove")}
    </p>
  );
}

/** The session's status for its tag, when the face knows it (not the demo). */
function sessionStatusOf(display: PromptBlobDisplay): SessionStatus | undefined {
  return display.sessionActivity
    ? { activity: display.sessionActivity, newer: display.newerCount ?? 0 }
    : undefined;
}

/** The face of a round that has ended: Done and Error are the two resting
 *  cards, and a question is the done card waiting on its answer (the draft
 *  row below takes it). Chosen here so the face itself stays phase-agnostic
 *  layout. */
function SettledState({
  mark,
  phase,
  display,
  task,
  boundTaskId,
  documentPath,
  actions,
}: {
  mark: React.ReactNode;
  phase: BlobPhase;
  display: PromptBlobDisplay;
  task: AgentTaskRow | undefined;
  boundTaskId: string | null;
  documentPath: string;
  actions: PromptBlobFaceActions;
}) {
  if (phase === "done" || phase === "needs-answer") {
    return (
      <DoneState
        mark={mark}
        choices={
          phase === "needs-answer" && display.choice && actions.pickOption ? (
            <ChoiceOptions
              choice={display.choice}
              onPick={actions.pickOption}
              onSend={() => void actions.sendFollowUp()}
            />
          ) : null
        }
        cancelled={display.cancelled}
        response={display.widgetResponse}
        fallbackText={display.summary}
        touchedFiles={display.touchedFiles}
        documentPath={documentPath}
        changes={display.changes}
        onOpenFile={(path, intent) => actions.openFile(path, intent)}
        session={task}
        sessionStatus={sessionStatusOf(display)}
        onOpenChat={(intent) =>
          boundTaskId && actions.openAgentTab(boundTaskId, intent)
        }
        onDismiss={actions.dismiss}
      />
    );
  }
  if (phase === "error") {
    return (
      <ErrorState
        message={display.errorMessage ?? undefined}
        onRetry={actions.retry}
        onEdit={actions.editPrompt}
        session={boundTaskId ? task : undefined}
        sessionStatus={sessionStatusOf(display)}
        onOpenChat={(intent) =>
          boundTaskId && actions.openAgentTab(boundTaskId, intent)
        }
        onDismiss={actions.dismiss}
      />
    );
  }
  return null;
}

/**
 * The inline prompt blob: the primary prompting surface, hosted by the
 * aiPrompt document node (ai-prompt-node.tsx) — part of the markdown AST in
 * the editor, present by default in empty documents, but serialized to
 * nothing so it never touches the file on disk. All interaction for the
 * turn it sends stays here — progress, transient tool activity, stop/edit,
 * auth and permission prompts, and the touched-documents summary — so the
 * chat tab is optional, opened only from the done-state affordance.
 *
 * State lives in the prompt service (../widgets-service.ts), keyed by the
 * widget's blobId: the dock unmounts unselected tabs, and a running turn
 * must survive that. Turns queue into the shared per-workspace session;
 * each widget watches only its own bound turn.
 */
/** One click from any bound phase to the session's full transcript
 *  (MET-104) — the done face has its own copy of this in DoneState. */
function openBoundChatAction(
  host: PromptWidgetHost,
  boundTaskId: string | null,
): ((intent?: OpenIntent) => void) | undefined {
  if (!boundTaskId) return undefined;
  return (intent) => host.openAgentTab(boundTaskId, intent);
}

/** Answering a session is talking to it: the widget pins it here. */
function answerPermissionAction(
  host: PromptWidgetHost,
  boundTaskId: string | null,
  prompts: PromptWidgetsApi,
  blobId: string,
): ((requestId: string, optionId: string) => void) | undefined {
  if (!boundTaskId) return undefined;
  return (requestId, optionId) => {
    prompts.engage(blobId);
    host.respondPermission(boundTaskId, requestId, optionId);
  };
}

/** A superseded card whose round has ended can be replied to here: its
 *  draft opens, and the caret goes in once it does. */
function replyHere(
  prompts: PromptWidgetsApi,
  editor: Editor,
  blobId: string,
  widget: PromptWidget,
): (() => void) | null {
  if (!widget.superseded) return null;
  if (!capabilitiesOf(widget.state, { summoned: false }).fieldEditable) return null;
  return () => {
    prompts.reopen(blobId);
    requestAnimationFrame(() => {
      const found = promptDraftRange(editor.state.doc, blobId);
      if (!found || editor.isDestroyed) return;
      editor.chain().focus(undefined, { scrollIntoView: false }).setTextSelection(found.to).run();
    });
  };
}

/** A card a newer one superseded keeps its answer and stays quiet until
 *  the user replies there: no edit, no retry. */
function voiced<T extends { editPrompt?: () => void; retry?: () => void }>(
  actions: T,
  superseded: boolean,
): T {
  return superseded ? { ...actions, editPrompt: undefined, retry: undefined } : actions;
}

function autoApproveAction(
  host: PromptWidgetHost,
  boundTaskId: string | null,
): (() => void) | undefined {
  if (!boundTaskId) return undefined;
  return () => host.autoApprove(boundTaskId);
}

/**
 * The draft as the face shows it. The node view renders the face for an
 * edit to the draft only in the states that show its text (`liveDraft`),
 * so elsewhere the prop trails the document: by any number of keystrokes.
 * (The draft's emptiness is its own node view's to show: PromptDraftNode.)
 * Those states read the document itself: entering one (Send) renders from
 * the widget's own subscription, with the prop as it was.
 */
function shownDraft(
  capabilities: WidgetCapabilities,
  prop: string | undefined,
  io: { read: () => string },
): string {
  return capabilities.liveDraft ? io.read() : (prop ?? "");
}

/**
 * Everything the face needs, assembled from the widget's state, the
 * collections and the action hooks. Splitting it out keeps the component
 * itself a container in the literal sense — one hook call and one element —
 * and gives the widget's wiring a name of its own.
 */
function usePromptBlobModel(placement: PromptBlobPlacement, aim: Aim) {
  const { prompts, blobId, workspacePath, documentPath, editor, getPos } =
    placement;
  const host = usePromptWidgetHost();
  const widget = useSyncExternalStore(
    useCallback((cb) => prompts.subscribe(blobId, cb), [prompts, blobId]),
    () => prompts.get(blobId),
  );
  const { boundTurnId, boundTaskId, state } = widget;
  const phase = phaseOf(state);
  const capabilities = capabilitiesOf(state, {
    summoned: placement.summoned === true,
    closed: draftClosed(widget),
  });
  // The draft is document content, so it arrives as a prop from the node
  // view rather than from the service. `draftIO` is how the actions write
  // it back.
  const draftIO = useDraftIO(prompts, editor, blobId, workspacePath);
  const draft = shownDraft(capabilities, placement.draft, draftIO);
  const reference = placement.reference ?? null;

  const { label: harnessLabel } = host.useDefaultHarness();
  const { kind } = placement;
  const actions = usePromptBlobActions({
    prompts,
    blobId,
    workspacePath,
    documentPath,
    editor,
    getPos,
    summoned: placement.summoned === true,
    reference,
    removeNode: placement.removeNode,
    draftIO,
    kind,
    aimed: aim.read,
  });

  const { turn, task, sortedEntries, taskTurns, pendingPermissions } = usePromptBlobRound({
    boundTurnId,
    boundTaskId,
  });

  useInFlightEscape({
    prompts,
    blobId,
    stoppable: capabilities.escape === "stop",
    stop: actions.stop,
  });
  const escapeToEditor = usePromptBlobFocus({
    blobId,
    editor,
    documentPath,
    getPos,
    draftIO,
  });

  const choice = useChoiceAnswer(widget, draft, actions.sendFollowUp);
  const { sendFollowUp, pickOption } = choice;

  const display = {
    ...usePromptBlobDisplay({
      review: prompts.review,
      phase,
      widget,
      sortedEntries,
      taskTurns,
      task,
      pendingPermission: pendingPermissions.length > 0,
    }),
    choice: choice.display,
    permission: pendingPermissions[0]
      ? { request: pendingPermissions[0], pending: pendingPermissions.length }
      : null,
  };

  const { fieldEditable } = capabilities;
  useComposerKeys({
    blobId,
    editor,
    documentPath,
    draftIO,
    capabilities,
    composing: state.name === "composing",
    actions: { ...actions, sendFollowUp, escapeToEditor },
    choiceKey: choice.onKey,
    kindKey: kind?.onComposerKey,
    toggleAim: aim.toggle,
  });

  const openBoundChat = openBoundChatAction(host, boundTaskId);
  const removalRefused = useRecently(widget.removalRefusedAt, 1500);

  return {
    phase,
    rules: {
      fieldEditable,
      removalRefused,
      removalRefusedAt: widget.removalRefusedAt,
    },
    record: widget,
    task,
    boundTaskId,
    workspacePath,
    trustName: harnessLabel,
    confirmTrust: state.name === "composing" && state.confirmingTrust,
    isSending: state.name === "sending",
    display,
    draft,
    draftIO,
    draftSlot: placement.draftSlot,
    reference,
    clearReference: placement.clearReference,
    kind,
    documentPath,
    actions: {
      ...voiced(actions, widget.superseded),
      sendFollowUp,
      pickOption,
      answerPermission: answerPermissionAction(host, boundTaskId, prompts, blobId),
      autoApprove: autoApproveAction(host, boundTaskId),
      escapeToEditor,
      openBoundChat,
      openFile: host.openFile,
      openAgentTab: host.openAgentTab,
    },
  };
}

export const PromptBlob = memo(function PromptBlob(
  placement: PromptBlobPlacement,
) {
  const { seat, aim } = useSeat(placement);
  return (
    <SeatProvider value={seat}>
      <PromptBlobFace {...usePromptBlobModel(placement, aim)} />
    </SeatProvider>
  );
});

/**
 * Where a fresh, unbound draft goes (MET-327): to the session pinned in
 * its document, which the user last talked to here — the picker shows it.
 * Tab aims it at a new session, and back.
 * Read at send time (`read`), so a pin that moves while the draft is open
 * is the one it goes to.
 */
function useAim(
  prompts: PromptWidgetsApi,
  workspacePath: string,
  documentPath: string,
  boundTaskId: string | null,
) {
  const host = usePromptWidgetHost();
  const pinned = useSyncExternalStore(prompts.subscribePins, () => prompts.pinned(documentPath));
  const [elsewhere, setElsewhere] = useState(false);
  const target = boundTaskId === null && !elsewhere ? pinned : null;
  const latest = useRef(target);
  latest.current = target;
  const read = useCallback(() => latest.current, []);
  const toggle = useCallback(() => {
    setElsewhere((value) => !value);
    // Away from the pinned session is to a new one: when the workspace's
    // shared session is the pinned one, the next send starts afresh on its
    // harness, as the picker's "new session" does.
    const harness = pinned ? prompts.sessions.get(pinned)?.harnessId : undefined;
    if (!elsewhere && pinned && harness && host.peekSession(workspacePath) === pinned) {
      host.dropSession(workspacePath, harness);
    }
  }, [prompts, host, workspacePath, pinned, elsewhere]);
  return { target, read, toggle: boundTaskId === null && pinned !== null ? toggle : null };
}

type Aim = Pick<ReturnType<typeof useAim>, "read" | "toggle">;

/** The widget's place among the document's sessions (MET-327): whether
 *  its session is pinned here, and its way through that session's
 *  changes. Stepping and answering pin the session; scrolling never does. */
function useSeat({
  prompts,
  blobId,
  workspacePath,
  documentPath,
  editor,
  getPos,
}: PromptBlobPlacement): { seat: Seat; aim: Aim } {
  const widget = useSyncExternalStore(
    useCallback((cb) => prompts.subscribe(blobId, cb), [prompts, blobId]),
    () => prompts.get(blobId),
  );
  const { boundTaskId } = widget;
  const aim = useAim(prompts, workspacePath, documentPath, boundTaskId);
  const pinned = useSyncExternalStore(
    prompts.subscribePins,
    () => boundTaskId !== null && prompts.pinned(documentPath) === boundTaskId,
  );
  const seat: Seat = {
    pinned,
    aimed: aim.target,
    reply: replyHere(prompts, editor, blobId, widget),
    togglePin: () => prompts.pin(documentPath, pinned ? null : boundTaskId),
    backToSeat() {
      const pos = getPos?.();
      const dom = pos === undefined ? null : editor.view.nodeDOM(pos);
      if (!(dom instanceof HTMLElement)) return;
      // Stuck, the card is not where it lives: its seat, just before it,
      // is.
      const seat = dom.previousElementSibling;
      glideTo(editor.view, seat instanceof HTMLElement && seat.matches("[data-prompt-seat]") ? seat : dom);
    },
  };
  return { seat, aim };
}

/**
 * The widget's send paths (round one + reply). The service runs the state
 * machine through `sending` and binds what the dispatch returns; this hook
 * owns what only the face knows — the trust gate, the draft, and where in
 * the document the prompt was sent from.
 */
function usePromptSendActions({
  prompts,
  blobId,
  workspacePath,
  documentPath,
  editor,
  getPos,
  draftIO,
  kind,
  aimed,
}: {
  prompts: PromptWidgetsApi;
  blobId: string;
  workspacePath: string;
  documentPath: string;
  editor: Editor;
  getPos?: () => number | undefined;
  draftIO: DraftIO;
  kind?: InteractionKind;
  /** The session an unbound draft goes to, read at send time: the pinned
   *  one unless the user aimed it elsewhere. */
  aimed: () => string | null;
}) {
  const { t } = useTranslation();
  const host = usePromptWidgetHost();
  const trust = host.useTrust(workspacePath);

  // The one prompt dispatch both send paths share: they differ only in
  // which task they target. The widget-context facts are read fresh on
  // every call — a reply may follow a round that filled the doc or moved
  // the node.
  const dispatchPrompt = useCallback(
    (taskId: string, text: string) => {
      const doc = editor.state.doc;
      // The reference rides the node, so it too is read fresh: a follow-up
      // keeps sending the round's referent for as long as the attr exists
      // (a re-parse from the file marker drops it, like the draft).
      const nodePos = findPromptNodePos(doc, blobId);
      const reference =
        nodePos !== null
          ? ((doc.nodeAt(nodePos)?.attrs.reference ??
              null) as PromptReference | null)
          : null;
      const { turnId, sentPrompt } = host.dispatchPrompt({
        taskId,
        text,
        workspacePath,
        target: widgetPromptTarget({
          documentPath,
          workspacePath,
          pos: getPos?.(),
          docContentSize: doc.content.size,
          isDocEmpty: !docHasRealContent(doc),
          reference,
          toRelativePath: host.toRelativePath,
        }),
      });
      return { taskId, turnId, workspacePath, documentPath, sentPrompt };
    },
    [host, blobId, documentPath, workspacePath, editor, getPos],
  );

  const send = useCallback(async () => {
    const text = draftIO.read().trim();
    if (!text) return;
    if (!host.ensureRuntime()) return;
    const { state } = prompts.get(blobId);
    const confirming = state.name === "composing" && state.confirmingTrust;
    if (!trust.isTrusted && !confirming) {
      prompts.askTrust(blobId);
      return;
    }
    if (confirming) {
      trust.grant();
      prompts.answerTrust(blobId);
    }
    const sent = await prompts.send(blobId, text, async () => {
      const taskId = await resolvePromptTarget(
        host,
        prompts.get(blobId).boundTaskId ?? aimed(),
        workspacePath,
      );
      return dispatchPrompt(taskId, text);
    });
    if (!sent) return;
    draftIO.write("");
    // The field closes while the agent works: the caret goes back to
    // the document rather than staying in a draft that takes no typing.
    draftIO.leave();
  }, [prompts, host, blobId, trust, workspacePath, dispatchPrompt, draftIO, aimed]);

  // Reply (MET-92): continue the conversation on the BOUND task — never the
  // shared session, which the picker may have re-targeted since this
  // widget's first round. A new FIFO turn on the same ACP session. No
  // trust gate: round one already required it for this workspace.
  // `compose` turns the draft into the prompt (a choice answer adds the
  // picked options to it).
  const sendFollowUp = useCallback(async (
    compose: (draft: string) => string = (draft) => draft,
  ) => {
    const text = compose(draftIO.read()).trim();
    const taskId = prompts.get(blobId).boundTaskId;
    if (!text || !taskId) return;
    if (!host.ensureRuntime()) return;
    // dispatchPrompt is infallible by contract: a missing task mints a
    // turnId whose row never appears. Check first; on a dead task keep the
    // draft and fall back to composing (re-send starts a fresh session).
    // Reachable covers a session that is merely asleep: a widget restored
    // from the document (MET-163) has no runtime until this prompt revives
    // it via session/load, which is exactly the point of persisting it.
    if (!(await host.isTaskReachable(taskId))) {
      toast(t("promptBlobSessionGone"));
      prompts.unbind(blobId);
      return;
    }
    const sent = await prompts.send(blobId, text, async () =>
      dispatchPrompt(taskId, text),
    );
    if (!sent) return;
    draftIO.write("");
    // The field closes while the agent works: the caret goes back to
    // the document rather than staying in a draft that takes no typing.
    draftIO.leave();
  }, [prompts, host, blobId, dispatchPrompt, t, draftIO]);

  // A kind's sends (../interaction-kind.ts) go to the session it answers,
  // whatever the widget is bound to now: no picker, no trust gate (the
  // agent placed it), and a session gone keeps the widget as it is.
  const latestKind = useRef(kind);
  latestKind.current = kind;
  const sendKind = useCallback(
    async (make: (draft: string) => InteractionSend | null) => {
      const current = latestKind.current;
      if (!current) return;
      const out = make(draftIO.read());
      if (!out || !host.ensureRuntime()) return;
      if (!(await host.isTaskReachable(current.taskId))) {
        toast(t("promptBlobSessionGone"));
        return;
      }
      const sent = await prompts.send(blobId, out.shown, async () => ({
        ...dispatchPrompt(current.taskId, out.text),
        // Listed (the rounds, the card) as the kind says, not as the
        // agent reads it.
        sentPrompt: out.shown,
      }));
      if (!sent) return;
      prompts.holdTakeBack(blobId, { typed: out.typed, restore: out.restore });
      draftIO.write("");
      draftIO.leave();
      out.onSent?.();
    },
    [prompts, host, blobId, dispatchPrompt, t, draftIO],
  );
  const takeBackKind = useCallback(
    () => takeBackSend(prompts, blobId, latestKind.current, draftIO),
    [prompts, blobId, draftIO],
  );
  // Enter: while it waits, the kind's submit; after, a reply (a choice
  // answer composed into it as the prompt widget's is).
  const kindSend = useCallback(
    (compose: (draft: string) => string = (draft) => draft) =>
      sendKind((draft) => {
        const current = latestKind.current!;
        const { state } = prompts.get(blobId);
        if (current.waiting && state.name === "composing") return current.submit(draft);
        const text = compose(draft).trim();
        return text ? current.reply(text) : null;
      }),
    [sendKind, prompts, blobId],
  );

  if (kind) return { send: () => kindSend(), sendFollowUp: kindSend, sendKind, takeBackKind };
  return { send, sendFollowUp, sendKind, takeBackKind };
}

/**
 * The widget's imperative actions, extracted from PromptBlob so the
 * component body stays layout + phase branching. Every callback reads the
 * service and the document at call time rather than closing over render
 * values, so the callbacks stay stable across state changes.
 */
function usePromptBlobActions({
  prompts,
  blobId,
  workspacePath,
  documentPath,
  editor,
  getPos,
  summoned,
  reference,
  removeNode,
  draftIO,
  kind,
  aimed,
}: PromptBlobPlacement & {
  summoned: boolean;
  reference: PromptReference | null;
  draftIO: DraftIO;
  aimed: () => string | null;
}) {
  const host = usePromptWidgetHost();
  const { send, sendFollowUp, sendKind, takeBackKind } = usePromptSendActions({
    prompts,
    blobId,
    workspacePath,
    documentPath,
    editor,
    getPos,
    draftIO,
    kind,
    aimed,
  });
  const isKind = kind !== undefined;
  const latestKind = useRef(kind);
  latestKind.current = kind;

  // Unbind and pull the sent prompt back into the composer, caret at its
  // end. A draft already being typed (a half-written reply) always wins
  // over the restored prompt. Shared by Edit and a withdrawn queued turn.
  const restorePromptToDraft = useCallback(() => {
    const { lastSentPrompt } = prompts.get(blobId);
    prompts.unbind(blobId);
    draftIO.write(draftIO.read() || lastSentPrompt);
  }, [prompts, blobId, draftIO]);

  // Edit: pull the sent prompt back into the composer. A queued turn is
  // withdrawn; a running/finished one keeps going — re-send is a new turn.
  const editPrompt = useCallback(() => {
    prompts.withdraw(blobId, host);
    restorePromptToDraft();
  }, [prompts, host, blobId, restorePromptToDraft]);

  // Retry: run the failed turn again on its own session, as it was sent —
  // the widget stays on its round, which goes back to working. Only a
  // session that can't take it any more (gone, or never started) starts
  // over: the prompt goes back into the composer and out to a new one.
  const retry = useCallback(() => {
    const { boundTaskId, boundTurnId } = prompts.get(blobId);
    if (boundTaskId && boundTurnId && host.retryTurn(boundTaskId, boundTurnId)) return;
    // A kind's send is its own (an answer, a reply to the agent that
    // placed it): one its session can't run again isn't started over.
    if (isKind) return;
    editPrompt();
    void send();
  }, [prompts, blobId, host, editPrompt, send, isKind]);

  // Stop (the button, and Escape while the agent works): a queued turn is
  // withdrawn and its prompt comes back to the composer; a running one is
  // cancelled and the widget stays on its round, which settles as Stopped.
  const stop = useCallback(() => {
    if (prompts.stop(blobId, host) !== "withdrawn") return;
    if (latestKind.current) takeBackKind();
    else restorePromptToDraft();
  }, [prompts, host, blobId, restorePromptToDraft, takeBackKind]);

  // In a doc with real content the widget is transient — ✕ removes the
  // node outright. In an empty doc removal is pointless (the keeper would
  // reinsert), so just reset to composing.
  const dismiss = useCallback(() => {
    prompts.unbind(blobId);
    if (removeNode && docHasRealContent(editor.state.doc)) removeNode();
  }, [prompts, blobId, removeNode, editor]);

  // The revert half of the "/" summon: Esc or a second "/" while the
  // composer is still empty turns the widget back into a literal "/". A
  // selection-summoned widget never inserted a "/", so its revert is plain
  // removal with the caret restored — deliberately, a second "/" there
  // dismisses rather than reverting-to-slash.
  const revertToSlash = useMemo(() => {
    if (!summoned || !removeNode || isKind) return undefined;
    return reference
      ? () => removeNode({ restoreCaret: true })
      : () => removeNode({ insertSlash: true });
  }, [summoned, reference, removeNode, isKind]);

  // Backspace on an empty composer: the widget just disappears. A summoned
  // instance restores the paragraph the summon consumed (as if "/" was
  // never typed); one restored from a saved marker is removed outright —
  // that edit drops the marker from the file, and ⌘Z brings it back. In a
  // doc with no real content removal is pointless (the keeper would
  // reinsert with the caret kicked out of the draft), so nothing happens —
  // the extension's Backspace clamp swallows the key either way (repro:
  // prompt-widget-backspace.test.tsx).
  const backspaceDismiss = useMemo(() => {
    // A kind is in the file: an empty draft never takes it out.
    if (!removeNode || isKind) return undefined;
    return () => {
      if (summoned) {
        // A selection summon consumed no paragraph — deleting the widget
        // and restoring the caret is the whole "as if never typed".
        removeNode(
          reference ? { restoreCaret: true } : { restoreParagraph: true },
        );
        return;
      }
      if (docHasRealContent(editor.state.doc)) removeNode();
    };
  }, [summoned, reference, removeNode, editor, isKind]);

  // Picking a session on a widget that already belongs to one re-targets
  // THIS widget (and its document marker), rather than only moving the
  // workspace's shared session — otherwise the icon would name one session
  // and the prompt would go to another.
  const rebindSession = useCallback(
    (taskId: string) => {
      host.adoptSession(workspacePath, taskId);
      prompts.rebind(blobId, taskId);
    },
    [prompts, host, blobId, workspacePath],
  );

  // A new conversation drops the workspace's shared session and this
  // widget's own: a widget the picker bound to a session would otherwise
  // keep sending there (and keep showing its mark).
  const newSession = useCallback(
    (harnessId: string) => {
      host.dropSession(workspacePath, harnessId);
      prompts.unbind(blobId);
    },
    [prompts, host, blobId, workspacePath],
  );

  return {
    send,
    sendFollowUp,
    sendKind,
    // Edit pulls a prompt back into the composer; a kind has no composer
    // to pull its send back into.
    editPrompt: isKind ? undefined : editPrompt,
    retry,
    stop,
    dismiss,
    revertToSlash,
    backspaceDismiss,
    rebindSession,
    newSession,
  };
}

/** True for `ms` after `at` — a moment the face shows briefly. */
function useRecently(at: number | null, ms: number): boolean {
  const [now, setNow] = useState(() => Date.now());
  const recent = at !== null && now - at < ms;
  useEffect(() => {
    if (at === null) return;
    setNow(Date.now());
    const timeout = setTimeout(() => setNow(Date.now()), ms);
    return () => clearTimeout(timeout);
  }, [at, ms]);
  return recent;
}

/**
 * Debounces the tool-activity label the same way the editor status bar
 * debounces "saved" (status-bar.tsx's useDebouncedSyncState): a new label
 * lands immediately, but clearing back to null waits out `delay` — a tool
 * call that starts and finishes inside the window never flashes on and off.
 */
function useDebouncedActiveToolLine(
  label: string | null,
  delay: number = 300,
): string | null {
  const [debounced, setDebounced] = useState(label);
  useEffect(() => {
    if (label !== null) {
      setDebounced(label);
      return;
    }
    const timeout = setTimeout(() => setDebounced(null), delay);
    return () => clearTimeout(timeout);
  }, [label, delay]);
  return debounced;
}

/**
 * The draft row: the one place the widget's content hole lives.
 *
 * ProseMirror requires a node's contentDOM to stay mounted, so the hole is
 * rendered here unconditionally and never moves between parents — the phase
 * dresses the row around it (session picker and trust warning while
 * composing, a divider while replying) and hides it outright in the phases
 * that have no composer at all. That single hole is also why the initial
 * composer and the follow-up reply can share one draft: they are the same
 * text in the document, at different points in the round.
 */
function DraftRow({
  phase,
  kind,
  editable,
  draftSlot,
  confirmTrust,
  trustName,
  workspacePath,
  boundTaskId,
  onSelectSession,
  onNewSession,
  focusComposer,
}: {
  phase: BlobPhase;
  /** A kind's draft is always a reply row: a note while the kind waits,
   *  then replies; shown closed once its session is gone. */
  kind?: InteractionKind;
  /** Takes typing; otherwise hidden and closed to the caret. Unset (a
   *  face with no widget behind it): read off the phase. */
  editable?: boolean;
  draftSlot: React.ReactNode;
  confirmTrust: boolean;
  trustName: string;
  workspacePath: string;
  boundTaskId?: string | null;
  onSelectSession?: (taskId: string) => void;
  onNewSession?: (harnessId: string) => void;
  /** Put the caret back in this widget's composer. */
  focusComposer: () => void;
}) {
  const { t } = useTranslation();
  const placeholder = useDraftPlaceholder(phase, kind);
  const { composing, open, shown } = draftRowState(phase, kind, editable);
  return (
    <div className="flex flex-col" hidden={!shown}>
      <div
        className={cn(
          "flex items-start",
          composing
            ? "gap-1.5 px-1.5 py-1"
            : "mt-1 gap-1.5 border-t border-border/60 px-2.5 pt-1.5",
        )}
      >
        {composing ? (
          <div contentEditable={false}>
            <SessionPicker
              workspacePath={workspacePath}
              boundTaskId={boundTaskId}
              onSelectSession={onSelectSession}
              onNewSession={onNewSession}
              onClose={focusComposer}
            />
          </div>
        ) : null}
        {/* The placeholder is painted from here rather than by the editor's
            Placeholder extension: that extension has one string for the
            whole document, and this row knows which prompt it is asking
            for. Whether the draft is empty, the draft itself marks
            (data-draft-empty), so filling it renders nothing here. */}
        <div
          data-prompt-draft=""
          // A field that doesn't take typing is outside the editing host:
          // nothing — keys, IME, spellcheck, a stray click — edits it.
          contentEditable={open ? undefined : false}
          data-placeholder={placeholder}
          className={cn(
            "prompt-editor relative min-w-0 flex-1 whitespace-pre-wrap break-words",
            composing ? "pt-1 pb-1.5 text-sm" : "text-xs",
          )}
        >
          {draftSlot}
        </div>
      </div>
      {composing && confirmTrust && (
        <span
          contentEditable={false}
          className="px-3 pb-1.5 text-[0.6875rem] text-warning"
        >
          {t("promptBlobTrustWarning", { name: trustName })}
        </span>
      )}
    </div>
  );
}

/** How the draft row stands: dressed as the composer (a fresh prompt, never
 *  a kind's), taking typing, and shown — a kind whose session is gone says
 *  so where its reply would go, closed. */
function draftRowState(phase: BlobPhase, kind: InteractionKind | undefined, editable: boolean | undefined) {
  const open = editable ?? takesTyping(phase);
  const ended = kind !== undefined && !kind.live && takesTyping(phase);
  return { composing: phase === "composing" && !kind, open, shown: open || ended };
}

function draftPlaceholderKey(phase: BlobPhase, kind?: InteractionKind) {
  if (kind && phase === "composing") return kind.waiting ? kind.placeholder : "promptBlobReply";
  if (phase === "composing") return "promptBlobPlaceholder";
  return phase === "needs-answer" ? "promptBlobAnswer" : "promptBlobReply";
}

/** The draft's placeholder; with dictation on, the same sentence also says
 *  which key to hold (e.g. "right ⌥"). A kind whose session is gone says
 *  so instead. */
function useDraftPlaceholder(phase: BlobPhase, kind?: InteractionKind): string {
  const { t } = useTranslation();
  const dictationKey = usePromptWidgetHost().useDictationKey?.();
  if (kind && !kind.live) return t(kind.endedPlaceholder);
  const key = draftPlaceholderKey(phase, kind);
  return dictationKey ? t(`${key}Dictation`, { key: dictationKey }) : t(key);
}

/** What leads a response's heading: the logo of the harness that answered.
 *  Read off the bound task's own row: the picker's list drops a session
 *  once it is cancelled or failed, and the answer still came from it.
 *  While someone dictates a reply, the wave stands in for it, as it does
 *  for the picker's logo on a fresh prompt; the cell keeps the logo's size,
 *  so the heading doesn't move. */
function HarnessMark({
  task,
  workspacePath,
  boundTaskId,
}: {
  task: AgentTaskRow | undefined;
  workspacePath: string;
  boundTaskId: string | null;
}) {
  const host = usePromptWidgetHost();
  const { HarnessLogo } = host.slots;
  const target = useTargetHarnessId(workspacePath, boundTaskId);
  const harnessId = task?.harnessId ?? target;
  if (!host.dictation) return <HarnessLogo harnessId={harnessId} className="size-3" />;
  return (
    <span className="dictation-swap size-3 [grid-template:0.75rem/0.75rem]">
      <HarnessLogo harnessId={harnessId} className="dictation-idle-only size-3" />
      <VoiceWave level={host.dictation.level} hearing={host.dictation.hearing} size="0.95rem" className="dictation-active-only" />
    </span>
  );
}

/**
 * The in-flight face: the sent prompt for context, and — only while a tool
 * call is actually in flight — a shimmering tool-activity line above it. No
 * label means no line: the spinner alone carries "working", and a filler
 * label would just pad the row. Edit/Stop only show up once there's a bound
 * turn to act on (queued/running/etc.) — the brief pre-turn "sending" face
 * reuses this same row, shimmering, with no buttons. The button slots stay
 * reserved (invisible, not unmounted) either way so the row's width — and
 * the sending→running handoff — doesn't jump when they appear.
 */
function StatusRow({
  label,
  shimmer,
  prompt,
  teaser,
  onEdit,
  onStop,
  stopLabel,
  session,
  sessionStatus,
  onOpenChat,
}: {
  label?: string;
  shimmer?: boolean;
  prompt: string;
  /** Latest assistant text, shown instead of `prompt` while running so the
   *  row reflects live progress rather than the static original ask. */
  teaser?: string;
  onEdit?: () => void;
  onStop?: () => void;
  stopLabel?: string;
  /** The bound session: its tag ends the row (MET-284). */
  session?: SessionMark;
  /** What that session is up to besides this widget, on its tag. */
  sessionStatus?: SessionStatus;
  /** Jump to the bound session's chat (MET-104) — present in every bound
   *  phase, so a pending prompt is one click from its full transcript. */
  onOpenChat?: (intent?: OpenIntent) => void;
}) {
  const secondLine = teaser ?? prompt;
  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5" data-seat-head="">
      {shimmer && (
        <OrbLoader state="connecting" className="text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1">
        {label?.trim() && (
          <div
            className={cn(
              "truncate text-xs font-medium capitalize",
              shimmer && "shimmer text-muted-foreground",
            )}
          >
            {label}
          </div>
        )}
        {secondLine.trim() && (
          <div className="truncate text-[0.6875rem] text-muted-foreground">
            {secondLine}
          </div>
        )}
      </div>
      <StatusControls
        onEdit={onEdit}
        onStop={onStop}
        stopLabel={stopLabel}
        session={session}
        sessionStatus={sessionStatus}
        onOpenChat={onOpenChat}
      />
    </div>
  );
}

/** The in-flight row's controls: Edit and Stop, reserved (invisible, not
 *  unmounted) when absent, then the session tag. */
function StatusControls({
  onEdit,
  onStop,
  stopLabel,
  session,
  sessionStatus,
  onOpenChat,
}: {
  onEdit?: () => void;
  onStop?: () => void;
  stopLabel?: string;
  session?: SessionMark;
  sessionStatus?: SessionStatus;
  onOpenChat?: (intent?: OpenIntent) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <ControlButton
        title={t("promptBlobEdit")}
        aria-label={t("promptBlobEdit")}
        disabled={!onEdit}
        className={onEdit ? undefined : "invisible"}
        onClick={onEdit}
      >
        <Pencil />
      </ControlButton>
      <ControlButton
        title={stopLabel}
        aria-label={stopLabel}
        disabled={!onStop}
        className={onStop ? undefined : "invisible"}
        onClick={onStop}
      >
        <Square className="fill-current" />
      </ControlButton>
      {/* Last, not among the actions: the session the row belongs to. */}
      <SeatControls />
      <SessionTag
        session={session}
        status={sessionStatus}
        onOpenChat={onOpenChat}
      />
    </>
  );
}

/** The done face's first row: status icon + the one-line outcome summary.
 *  The line doubles as the expand/collapse toggle when there's a body to
 *  show (disabled otherwise — a bare Done/Stopped label has nothing to
 *  expand). Amber tint mirrors the issue callout below. */
/** The selection this widget was summoned over — one muted line above the
 *  face, in every phase: the sent and done cards keep showing what the
 *  round was about. Truncated to a single line; the tooltip carries a
 *  larger (still bounded) window of the captured text. The ✕ drops the
 *  reference and leaves a regular widget behind. */
export function ReferenceChip({
  text,
  phase,
  onRemove,
}: {
  text: string;
  phase: BlobPhase;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const firstLine = text.split("\n", 1)[0];
  const remove = referenceRemovalArmed(phase) ? onRemove : undefined;
  return (
    <div className="px-2 pt-1.5 text-[0.5625rem] leading-tight text-muted-foreground/80">
      {/* The whole quote is one hoverable box: highlighting it as a unit is
          what scopes the ✕ inside to the quote — a corner ✕ on the card
          reads as "dismiss the widget". */}
      <div
        // inline-flex, not flex: the box hugs the quote instead of claiming
        // the card's full width — hover only lights up where the text is.
        className="group/ref inline-flex max-w-full items-center gap-1 rounded-sm px-1 py-0.5 transition-colors hover:bg-accent/50"
        title={text.length > 600 ? `${text.slice(0, 600)}…` : text}
      >
        <TextQuote className="size-2.5 shrink-0" />
        <span className="min-w-0 truncate italic">{firstLine}</span>
        {remove && (
          <ControlButton
            title={t("promptBlobReferenceRemove")}
            aria-label={t("promptBlobReferenceRemove")}
            className={cn(
              "h-3.5 min-w-3.5 rounded-sm [&_svg]:size-2.5",
              "opacity-[var(--control-open,0)] focus-visible:opacity-100 group-hover/ref:opacity-100",
            )}
            onClick={remove}
          >
            <X />
          </ControlButton>
        )}
      </div>
    </div>
  );
}

/** What a touched-file chip does. "toggle": this document, where the
 *  session changed something — the chip turns its changes on and off.
 *  "open-highlighted": another document it changed — opening shows them
 *  there. "open": no changes to show, the chip only opens the file. */
type ChipAction = "toggle" | "open-highlighted" | "open";

function chipAction(
  path: string,
  documentPath: string,
  changes: PromptChangeNavigation | undefined,
): ChipAction {
  if (!changes?.counts.has(path)) return "open";
  return path === documentPath ? "toggle" : "open-highlighted";
}

/** The documents a finished turn wrote to, each a shortcut back into the
 *  file — and the switch for showing what the session changed (see
 *  `chipAction`). Its own component so the done face stays readable — that
 *  face is already the branchiest part of the widget. */
function TouchedFileChips({
  paths,
  documentPath,
  changes,
  onOpenFile,
}: {
  paths: string[];
  documentPath: string;
  changes: PromptChangeNavigation | undefined;
  onOpenFile: (path: string, intent?: OpenIntent) => void;
}) {
  const { t } = useTranslation();
  if (paths.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {paths.map((path) => {
        const action = chipAction(path, documentPath, changes);
        if (action === "open" || !changes) {
          return (
            <OpenInNewTabContextMenu
              key={path}
              label={t("openInNewTab")}
              onOpenInNewTab={() => onOpenFile(path, "new-tab")}
            >
              <ControlButton
                shape="tag"
                title={path}
                onClick={(event) => onOpenFile(path, openIntentOf(event))}
              >
                <FileText />
                {basename(path)}
              </ControlButton>
            </OpenInNewTabContextMenu>
          );
        }
        const chip = (
          <ChangeChip
            key={path}
            path={path}
            toggle={action === "toggle"}
            changes={changes}
            onOpenFile={onOpenFile}
          />
        );
        // The toggle is this widget's own document, already in front.
        if (action === "toggle") return chip;
        return (
          <OpenInNewTabContextMenu
            key={path}
            label={t("openInNewTab")}
            onOpenInNewTab={() => {
              changes.showChanges();
              onOpenFile(path, "new-tab");
            }}
          >
            {chip}
          </OpenInNewTabContextMenu>
        );
      })}
    </div>
  );
}

/** A chip for a document the session changed: its dot, in the session's
 *  colour, is filled while those changes are shown. */
function ChangeChip({
  path,
  toggle,
  changes,
  onOpenFile,
}: {
  path: string;
  toggle: boolean;
  changes: PromptChangeNavigation;
  onOpenFile: (path: string, intent?: OpenIntent) => void;
}) {
  const { t } = useTranslation();
  const on = changes.reviewing;
  return (
    <ControlButton
      shape="tag"
      title={toggle ? t("promptChangesHighlight") : path}
      aria-pressed={toggle ? on : undefined}
      className={cn(
        on && "bg-(--prompt-change)/15 text-foreground hover:bg-(--prompt-change)/25",
      )}
      // The dot and the tint take the colour of the session's gutter bars —
      // the chip and the marks it shows read as one thing.
      style={{ "--prompt-change": changes.color } as CSSProperties}
      onClick={(event) => {
        if (toggle) return changes.toggleReview();
        changes.showChanges();
        onOpenFile(path, openIntentOf(event));
      }}
    >
      <ChangeDot on={on} />
      {basename(path)}
      {/* The dot says what the chip toggles to the eye; this says it to a
          screen reader. aria-pressed carries on/off. */}
      <span className="sr-only">{t("promptChangesHighlight")}</span>
    </ControlButton>
  );
}

function ChangeDot({ on }: { on: boolean }) {
  return (
    <span aria-hidden className="flex size-3 items-center justify-center">
      <span
        className={cn(
          "size-2 rounded-full ring-[1.5px] ring-(--prompt-change) ring-inset transition-colors",
          on ? "bg-(--prompt-change)" : "bg-transparent",
        )}
      />
    </span>
  );
}

/** Done: the widget's single resting face — the response as
 *  WidgetResponseView renders it (the chat's widget_respond card shows the
 *  same view), plus this placement's own chrome: Open chat and Dismiss in
 *  the heading row, the touched-file chips below.
 *  No Edit here: Reply continues the session, ✕ dismisses; rewriting from
 *  scratch is what a fresh widget is for.
 *  Exported for tests only — mounting the whole PromptBlob needs Tiptap and
 *  live collections; the done face is testable standalone. */
export function DoneState({
  mark,
  choices,
  cancelled,
  response,
  fallbackText,
  touchedFiles,
  documentPath = "",
  changes,
  onOpenFile,
  session,
  sessionStatus,
  onOpenChat,
  onDismiss,
}: {
  /** Leads the heading row (HarnessMark). */
  mark?: React.ReactNode;
  /** The open choice question's controls, under the question. */
  choices?: React.ReactNode;
  cancelled: boolean;
  response: WidgetResponse | null;
  /** Latest assistant text of the bound turn — the summary line when the
   *  agent didn't deliver a widget_respond response. */
  fallbackText: string | null;
  touchedFiles: string[];
  /** The document this widget lives in: its chip toggles the changes. */
  documentPath?: string;
  /** The session's changes. Absent: every chip just opens its file. */
  changes?: PromptChangeNavigation;
  onOpenFile: (path: string, intent?: OpenIntent) => void;
  /** The bound session: its tag ends the heading row, the way to its chat. */
  session?: SessionMark;
  /** What that session is up to besides this widget, on its tag. */
  sessionStatus?: SessionStatus;
  onOpenChat: (intent?: OpenIntent) => void;
  onDismiss: () => void;
}) {
  return (
    <WidgetResponseView
      response={response}
      fallbackText={fallbackText}
      cancelled={cancelled}
      mark={mark}
      actions={
        <DismissControls
          session={session}
          sessionStatus={sessionStatus}
          onOpenChat={onOpenChat}
          onDismiss={onDismiss}
        />
      }
    >
      {choices}
      <TouchedFileChips
        paths={touchedFiles}
        documentPath={documentPath}
        changes={changes}
        onOpenFile={onOpenFile}
      />
    </WidgetResponseView>
  );
}

/** A settled heading row's end: the session's tag, then ✕. */
function DismissControls({
  session,
  sessionStatus,
  onOpenChat,
  onDismiss,
}: {
  session?: SessionMark;
  sessionStatus?: SessionStatus;
  onOpenChat: (intent?: OpenIntent) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <SeatControls />
      <SessionTag
        session={session}
        status={sessionStatus}
        onOpenChat={onOpenChat}
      />
      <ControlButton
        title={t("promptBlobDismiss")}
        aria-label={t("promptBlobDismiss")}
        onClick={onDismiss}
      >
        <X />
      </ControlButton>
    </>
  );
}

/** Failed: the turn error plus Retry (same prompt again) / Edit (rewrite
 *  from scratch, fresh shared-session path) / Dismiss, and the reply row
 *  (say something new on the SAME session — errors don't kill it). */
function ErrorState({
  message,
  onRetry,
  onEdit,
  session,
  sessionStatus,
  onOpenChat,
  onDismiss,
}: {
  message: string | undefined;
  onRetry?: () => void;
  /** Absent for a kind: nothing to pull back into a composer. */
  onEdit?: () => void;
  /** The bound session: its tag sits before dismiss, as on the done face.
   *  The session lives on after a failed turn, and may need the user. */
  session?: SessionMark;
  sessionStatus?: SessionStatus;
  onOpenChat: (intent?: OpenIntent) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col px-2.5 py-1.5">
      <div className="flex items-center gap-2" data-seat-head="">
        <X className="size-3.5 shrink-0 text-destructive" />
        <span className="min-w-0 flex-1 truncate text-xs text-destructive">
          {t("promptBlobFailed")}
          {message ? ` ${message}` : ""}
        </span>
        {onRetry && (
          <ControlButton
            title={t("promptBlobRetry")}
            aria-label={t("promptBlobRetry")}
            onClick={onRetry}
          >
            <RotateCw />
          </ControlButton>
        )}
        {onEdit && (
          <ControlButton
            title={t("promptBlobEdit")}
            aria-label={t("promptBlobEdit")}
            onClick={onEdit}
          >
            <Pencil />
          </ControlButton>
        )}
        <SeatControls />
        {session && (
          <SessionTag
            session={session}
            status={sessionStatus}
            onOpenChat={onOpenChat}
          />
        )}
        <ControlButton
          title={t("promptBlobDismiss")}
          aria-label={t("promptBlobDismiss")}
          onClick={onDismiss}
        >
          <X />
        </ControlButton>
      </div>
    </div>
  );
}

/**
 * A choice question's answer: what is picked, which option the keys are
 * on, and how the reply carries the picks. Held per round: a new round (a
 * later question, or none) starts with nothing picked. Typing in the field
 * leaves the options. `sendFollowUp` and `pickOption` replace the plain
 * reply: outside a choice nothing is picked, so the reply is the draft.
 */
function useChoiceAnswer(
  widget: PromptWidget,
  draft: string,
  sendReply: (compose: (draft: string) => string) => Promise<void>,
) {
  const response = widget.outcome?.response ?? null;
  const asking =
    widget.state.name === "asking" && widget.state.ask.kind === "question";
  const options = asking ? (response?.options ?? null) : null;
  const multiple = response?.kind === "multiple_choice";
  const turnId = widget.boundTurnId;
  const [picks, setPicks] = useState<ChoicePicks>(() => noPicks(turnId));
  const round = options && picks.turnId === turnId ? picks : noPicks(turnId);
  /** Change this round's picks; another round's start from nothing. */
  const update = useCallback(
    (change: (round: ChoicePicks) => Partial<ChoicePicks>) =>
      setPicks((previous) => {
        const base = previous.turnId === turnId ? previous : noPicks(turnId);
        const next = { ...base, ...change(base) };
        return next.picked === previous.picked &&
          next.focused === previous.focused &&
          next.turnId === previous.turnId
          ? previous
          : next;
      }),
    [turnId],
  );
  const focus = useCallback(
    (index: number | null) => update(() => ({ focused: index })),
    [update],
  );
  useEffect(() => focus(null), [draft, focus]);
  // So does any pointer press — the field, a chip, the document — and the
  // window losing focus: a digit is then typed, never a stale pick.
  const navigating = round.focused !== null;
  useEffect(() => {
    if (!navigating) return;
    const leave = () => focus(null);
    window.addEventListener("pointerdown", leave, true);
    window.addEventListener("blur", leave);
    return () => {
      window.removeEventListener("pointerdown", leave, true);
      window.removeEventListener("blur", leave);
    };
  }, [navigating, focus]);

  const sendFollowUp = useCallback(
    () => sendReply((typed) => composeChoiceAnswer(round.picked, typed)),
    [sendReply, round.picked],
  );
  const pickOption = useCallback(
    (option: string) => {
      if (!multiple) {
        void sendReply((typed) => composeChoiceAnswer([option], typed));
        return;
      }
      update(({ picked }) => ({
        picked: picked.includes(option)
          ? picked.filter((each) => each !== option)
          : [...picked, option],
      }));
    },
    [multiple, sendReply, update],
  );
  /** A key in the field: consumed or not, or null when it isn't one of the
   *  options' keys (deriveChoiceKey). */
  const onKey = (key: string, typed: string): boolean | null => {
    if (!options) return null;
    const action = deriveChoiceKey({
      key,
      focused: round.focused,
      count: options.length,
      multiple,
      picked: round.picked.length,
      draftEmpty: typed.trim().length === 0,
    });
    if (!action) return null;
    if ("focus" in action) {
      focus(action.focus);
      return action.consumed;
    }
    if ("send" in action) void sendFollowUp();
    else {
      focus(action.pick);
      pickOption(options[action.pick]);
    }
    return true;
  };
  const display: ChoiceDisplay | null = options
    ? { options, multiple, picked: round.picked, focused: round.focused }
    : null;
  return { display, sendFollowUp, pickOption, onKey };
}

type ChoiceAnswer = ReturnType<typeof useChoiceAnswer>;

type ChoicePicks = {
  turnId: string | null;
  picked: string[];
  /** The option the keys are on; null while they are in the field. */
  focused: number | null;
};

function noPicks(turnId: string | null): ChoicePicks {
  return { turnId, picked: [], focused: null };
}

/** A choice question's options, inline: a chip per option. A single
 *  choice's chip answers on click; a multiple choice's chip carries a
 *  checkbox, and once something is picked a small send arrow ends the row
 *  (Enter sends the picks too). While the keys are on the options (↑ from
 *  the field) the focused chip is ringed and each chip leads with the
 *  digit that picks it. The field below still takes a typed answer or a note. */
function ChoiceOptions({
  choice,
  onPick,
  onSend,
}: {
  choice: ChoiceDisplay;
  onPick: (option: string) => void;
  onSend: () => void;
}) {
  const { t } = useTranslation();
  const navigating = choice.focused !== null;
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 pt-0.5"
      data-choice={choice.multiple ? "multiple" : "single"}
    >
      {choice.options.map((option, index) => {
        const picked = choice.picked.includes(option);
        const chip = cn(
          choiceChipClass,
          choice.focused === index && "ring-1 ring-ring",
          picked && pickedChipClass,
        );
        // While the options have the keys, the digit that picks it; else
        // its chord's keycap, shown with ⌥ like the widget's buttons'.
        const digit =
          navigating && index < 9 ? (
            <Kbd data-choice-key="" className="h-3 min-w-3 rounded-[3px] px-0.5 text-[0.5rem] leading-none">
              {index + 1}
            </Kbd>
          ) : (
            <ControlKey />
          );
        const control = { [CONTROL_ATTRIBUTE]: "choice" satisfies ControlFamily };
        return choice.multiple ? (
          <label
            key={option}
            className={chip}
            {...control}
            data-choice-focused={choice.focused === index || undefined}
          >
            {digit}
            <Checkbox
              className="size-3 rounded-[3px] [&_svg]:size-2.5"
              checked={picked}
              onCheckedChange={() => onPick(option)}
              data-choice-option={option}
            />
            {option}
          </label>
        ) : (
          <button
            key={option}
            type="button"
            className={chip}
            {...control}
            data-choice-option={option}
            data-choice-focused={choice.focused === index || undefined}
            onClick={() => onPick(option)}
          >
            {digit}
            {option}
          </button>
        );
      })}
      {choice.multiple && choice.picked.length > 0 && (
        <ControlButton
          title={t("send")}
          aria-label={t("send")}
          className={"ml-auto"}
          onClick={onSend}
        >
          <CornerDownLeft />
        </ControlButton>
      )}
    </div>
  );
}

