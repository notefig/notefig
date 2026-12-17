/**
 * The renderer half every kind's node shares (./node.ts), made per kind by
 * `createAgentWidgetView`: a React node view that reads the instance from
 * its attrs, checks them against the kind's schemas (./kinds/<kind>/kind.ts),
 * and draws it with the interaction widgets' engine (the prompt widget's,
 * ../prompt/ui/prompt-blob.tsx) as a kind of its own
 * (../prompt/interaction-kind.ts). So everything after the user acts on it
 * is the prompt widget's, the same for every kind: the card, the heading
 * rows and their keyed controls, the reply draft (dictation, mentions, its
 * keys), the round, Stop, the session's tag, and a working widget's
 * refusal to be removed. What the node view adds:
 *
 * - the head: the kind's face (./face.ts), handed the heading row;
 * - the sends: an answer, then replies, each opening with a line naming the
 *   widget (kind, id, title, file), so the agent knows which of the widgets
 *   it placed was answered — to the session the widget's comment names;
 * - the state: the user's work on it, written into the node's state attr —
 *   an ordinary document change, so it is saved into the file;
 * - the caret through the face's fields (./caret.ts).
 *
 * An instance this build can't draw (a kind it doesn't know, a body the
 * schema refuses) shows as a line saying so, and stays in the file as it
 * was (the node keeps its source).
 */
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { useEffect, useLayoutEffect, useState, type FocusEvent, type KeyboardEvent } from "react";
import type { EditorView } from "@tiptap/pm/view";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import type { Node as TiptapNode } from "@tiptap/core";
import { cn } from "@notefig/ui/utils";
import { controlChordOf, runBlockControl, setControlKeys } from "../block-controls/controls";
import { ControlButton } from "../block-controls/control-button";
import { reactNodeView } from "../react-node-view";
import type { WidgetRendererOptions } from "../define-widget";
import { usePromptWidgetHost } from "../prompt/host-context";
import type { PromptWidgetHost } from "../prompt/host";
import { blobCardClass, ENTERED_FROM_ABOVE } from "../prompt/state";
import { inertPromptWidgets } from "../prompt/widgets-service";
import { widgetCapabilities } from "../prompt/interactions";
import { usePromptBinding } from "../prompt/node-view";
import { PromptBlob } from "../prompt/ui/prompt-blob";
import { readDraftNode } from "../prompt/composer/draft-text";
import type { InteractionKind, InteractionSend } from "../prompt/interaction-kind";
import { enterFields, moveFromField } from "./caret";
import { agentWidgetKeysPlugin } from "./interactions";
import type { AgentWidgetAttrs } from "./node";
import type { AgentWidgetKind } from "./kind";
import type { AgentWidgetAnswer, AgentWidgetFace } from "./face";

/**
 * Keys in the face's own fields, which the editor never sees: the caret
 * moving through them and out (./caret.ts), and the block's chords, the
 * keys being on it while the caret is in a field (../block-controls). The
 * draft's keys are the editor's, as in a prompt widget.
 */
function caretHandlers(view: EditorView, getPos: () => number | undefined) {
  return {
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const scope = event.currentTarget;
      const chord = controlChordOf(event.nativeEvent);
      if (chord) {
        event.preventDefault();
        runBlockControl(scope, chord);
        return;
      }
      const pos = getPos();
      if (pos !== undefined && moveFromField(event.nativeEvent, scope, view, pos)) event.preventDefault();
    },
    onFocus: (event: FocusEvent<HTMLElement>) => setControlKeys(event.currentTarget, true),
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setControlKeys(event.currentTarget, false);
    },
  };
}

/** The line every send opens with: which widget, in which document. */
function agentWidgetReplyHeading(args: { kind: string; blobId: string; title: string; path: string }): string {
  return `[Widget ${args.kind} ${args.blobId} ${JSON.stringify(args.title)} in ${args.path}]`;
}

/**
 * The user's work on the widget, written into its node, out of the
 * document's undo history: undo there never takes back an answer already
 * sent (the widget would open again, and could be answered twice), nor an
 * edit under one. The fields keep their own undo.
 */
function writeAttrs(props: NodeViewProps, attrs: Record<string, unknown>): void {
  const pos = props.getPos();
  const { view } = props.editor;
  if (pos === undefined || view.state.doc.nodeAt(pos)?.type.name !== props.node.type.name) return;
  let tr = view.state.tr;
  for (const [key, value] of Object.entries(attrs)) tr = tr.setNodeAttribute(pos, key, value);
  view.dispatch(tr.setMeta("addToHistory", false));
}

/** What an answer leaves to put back if it is taken back. */
const isRestore = (value: unknown): value is { state: unknown } =>
  typeof value === "object" && value !== null && "state" in value;

/** Whether a task can still be prompted, as the host last answered (null
 *  until it has); asked again whenever its session's row changes (it
 *  ended, it was removed). */
function useReachable(host: PromptWidgetHost, taskId: string, row: unknown): boolean | null {
  const [reachable, setReachable] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    void host.isTaskReachable(taskId).then((answer) => {
      if (current) setReachable(answer);
    });
    return () => {
      current = false;
    };
  }, [host, taskId, row]);
  return reachable;
}

/** Remove, ending the fallback's row. */
function RemoveButton({ onRemove }: { onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <ControlButton aria-label={t("agentWidgetRemove")} title={t("agentWidgetRemove")} onClick={onRemove}>
      <X />
    </ControlButton>
  );
}

/** An instance this build can't draw: a line saying so, and Remove. A
 *  kind's node (`blobId` its id) holds a draft all the same, whose hole
 *  stays mounted (ProseMirror requires it), unseen and closed: no caret or
 *  typing goes into it. */
function UnreadableWidget({
  kind,
  interactive,
  blobId,
  prompts,
  onRemove,
}: {
  kind: string | null;
  /** A kind's node, holding a draft (not the fallback, an atom). */
  interactive: boolean;
  blobId: string | null;
  prompts: WidgetRendererOptions["prompts"];
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    if (blobId) prompts.setClosed(blobId, true);
  }, [prompts, blobId]);
  return (
    <NodeViewWrapper
      data-agent-widget=""
      data-agent-widget-kind={kind ?? ""}
      data-control-scope=""
      className="not-prose my-1"
    >
      <div
        contentEditable={false}
        className={cn("flex items-center gap-2 rounded-lg border px-2 py-1 text-xs text-muted-foreground", blobCardClass("done", false))}
      >
        <span className="flex-1">{t("agentWidgetUnreadable")}</span>
        <RemoveButton onRemove={onRemove} />
      </div>
      {interactive && <NodeViewContent hidden />}
    </NodeViewWrapper>
  );
}

type Readable = {
  props: NodeViewProps;
  attrs: AgentWidgetAttrs & { kind: string; blobId: string; taskId: string };
  face: AgentWidgetFace<never, never>;
  title: string;
  data: unknown;
  state: unknown;
};

function AgentWidgetView({
  props,
  kind,
  face,
}: {
  props: NodeViewProps;
  kind: AgentWidgetKind<never, never> | null;
  face: AgentWidgetFace<never, never> | null;
}) {
  const attrs = props.node.attrs as AgentWidgetAttrs;
  const data = kind?.data.safeParse(attrs.data);
  const { kind: name, blobId, taskId } = attrs;
  const { filePath, basePath } = props.extension.options as WidgetRendererOptions;
  if (!kind || !face || !data?.success || !name || !blobId || !taskId || !filePath || !basePath) {
    return (
      <UnreadableWidget
        kind={name}
        interactive={kind !== null}
        blobId={kind === null ? null : blobId}
        prompts={(props.extension.options as WidgetRendererOptions).prompts}
        onRemove={() => props.deleteNode()}
      />
    );
  }
  const state = kind.state.safeParse(attrs.state ?? undefined);
  return (
    <ReadableWidget
      props={props}
      attrs={{ ...attrs, kind: name, blobId, taskId }}
      face={face}
      title={kind.title(data.data as never)}
      data={data.data}
      state={state.success ? state.data : null}
    />
  );
}

/**
 * The kind the engine draws this instance as: its face as the head, its
 * answers and replies as sends to the session that placed it, and the
 * face's fields reached from the draft by the arrows.
 */
function useInteractionKind({ props, attrs, face, title, data, state }: Readable): {
  kind: InteractionKind;
  reachable: boolean | null;
} {
  const host = usePromptWidgetHost();
  const { filePath, basePath } = props.extension.options as WidgetRendererOptions;
  const { blobId, taskId } = attrs;
  const session = host.useSessionList(basePath).find((each) => each.taskId === taskId);
  // Until the host answers, as it last stood (the service's closed flag,
  // from an earlier mount); a widget never seen before is taken as live.
  const reachable = useReachable(host, taskId, session);
  const { prompts } = props.extension.options as WidgetRendererOptions;
  const live = reachable ?? !prompts.get(blobId).closed;
  const heading = agentWidgetReplyHeading({
    kind: attrs.kind,
    blobId,
    title,
    path: host.toRelativePath(basePath, filePath) ?? filePath,
  });
  const waiting = face.waiting(state as never);
  // An answer: what the card says was sent (under the face, which names
  // the widget, the answer's own words), its state written once it went,
  // and the state from before it put back if a Stop takes it back.
  const before = attrs.state;
  const send = (answer: AgentWidgetAnswer<unknown>, note: string): InteractionSend => ({
    text: `${heading}\n\n${answer.reply}`,
    shown: answer.shown ?? title,
    typed: note,
    onSent: () => writeAttrs(props, { state: answer.state, source: null }),
    restore: { state: before },
  });
  const { Face } = face;
  const fieldsFrom = (direction: "up" | "down") => {
    const pos = props.getPos();
    return pos !== undefined && enterFields(props.editor.view, pos, direction);
  };
  const kind: InteractionKind = {
    head: ({ heading: header, send: sendHead, phase }) => (
      <Face
        data={data as never}
        state={state as never}
        update={((next: unknown) => writeAttrs(props, { state: next, source: null })) as never}
        answer={((make: (note: string) => AgentWidgetAnswer<unknown> | null) =>
          sendHead((note) => {
            const answer = make(note);
            return answer && send(answer, note);
          })) as never}
        live={live}
        waiting={waiting}
        phase={phase}
        header={header}
      />
    ),
    waiting,
    placeholder: "agentWidgetNote",
    endedPlaceholder: "agentWidgetSessionEnded",
    taskId,
    live,
    submit: (note) => send(face.submit(data as never, state as never, note) as AgentWidgetAnswer<unknown>, note),
    // A reply taken back changes nothing of the widget's: its text comes
    // back to the draft.
    reply: (text) => ({ text: `${heading}\n\n${text}`, shown: text, typed: text }),
    // An answer taken back: the state from before it, so it waits again.
    withdrawn: (restore) => {
      if (isRestore(restore)) writeAttrs(props, { state: restore.state, source: null });
    },
    // While it waits, its fields are the draft's neighbours: an arrow from
    // above goes on into the first, ArrowUp at the draft's start into the
    // last.
    onComposerKey: (key) => {
      if (!waiting || !live) return false;
      if (key === ENTERED_FROM_ABOVE) return fieldsFrom("down");
      if (key === "ArrowUp") return fieldsFrom("up");
      return false;
    },
  };
  return { kind, reachable };
}

function ReadableWidget(readable: Readable) {
  const { props, attrs } = readable;
  const host = usePromptWidgetHost();
  const { filePath, basePath, prompts } = props.extension.options as WidgetRendererOptions;
  const { blobId, taskId } = attrs;
  // Bound to the session its comment names, as a prompt widget restored
  // from its marker is; the comment never changes its session.
  usePromptBinding({ prompts, host, filePath, blobId, persistedTaskId: taskId, writeTaskId: () => {} });
  const { kind, reachable } = useInteractionKind(readable);
  // Its session gone, the draft is closed for the whole document (typing
  // on the selected widget, the arrows), not only in the card: set before
  // paint, and only once the host has answered (until then it stays as
  // it was, closed if it was).
  useLayoutEffect(() => {
    if (reachable !== null) prompts.setClosed(blobId, !reachable);
  }, [prompts, blobId, reachable]);
  return (
    // not-prose: the widget is chrome in the document's flow, in the
    // widgets' type, as the prompt widget is. Its controls are numbered
    // here; the keys go on the node around it (../prompt/interactions.ts).
    <NodeViewWrapper
      data-agent-widget={blobId}
      data-agent-widget-kind={attrs.kind}
      // An interaction widget's, as the prompt widget's: the app's styles
      // for the widget key on it.
      data-interaction-widget=""
      // What a jump to one of its rounds reveals (the Everything list).
      data-blob-id={blobId}
      data-control-scope=""
      className="not-prose my-1"
      {...caretHandlers(props.editor.view, props.getPos)}
    >
      <PromptBlob
        prompts={prompts}
        blobId={blobId}
        workspacePath={basePath}
        documentPath={filePath}
        editor={props.editor}
        getPos={props.getPos}
        removeNode={() => props.deleteNode()}
        draft={props.node.firstChild ? readDraftNode(props.node.firstChild) : ""}
        draftSlot={<NodeViewContent />}
        kind={kind}
      />
    </NodeViewWrapper>
  );
}

/**
 * The renderer half for one kind's node (`base`, ./node.ts): the node view
 * drawing its instances with the kind's face. With `kind` null, the
 * fallback node's: a line saying this build can't draw it, and Remove,
 * with keys of its own (./interactions.ts). A kind's keys, the caret's way
 * in and out, and its removal are the interaction widgets', registered
 * once by the prompt widget's extension.
 */
export function createAgentWidgetView(
  base: TiptapNode,
  kind: AgentWidgetKind<never, never> | null,
  face: AgentWidgetFace<never, never> | null,
): TiptapNode {
  const View = (props: NodeViewProps) => <AgentWidgetView props={props} kind={kind} face={face} />;
  return base.extend<WidgetRendererOptions>({
    addOptions() {
      return { filePath: "", basePath: "", prompts: inertPromptWidgets() };
    },

    addProseMirrorPlugins() {
      return kind === null ? [agentWidgetKeysPlugin(base.name)] : [];
    },

    addNodeView() {
      const { prompts } = this.options;
      return reactNodeView(View, {
        // As the prompt widget's: typing in the draft renders the face only
        // when the widget's state reads the draft's text.
        update: ({ oldNode, newNode, updateProps }) => {
          if (!oldNode.sameMarkup(newNode) || widgetCapabilities(prompts, newNode).liveDraft) updateProps();
          return true;
        },
      });
    },
  });
}
