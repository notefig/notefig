/**
 * The renderer half every kind's node shares (./node.ts), made per kind by
 * `createAgentWidgetView`: a React node view that reads the instance from
 * its attrs, checks them against the kind's schemas (./kinds/<kind>/kind.ts),
 * and hands the kind's face what every kind gets the same way:
 *
 * - the card and its heading row, as the prompt widget's: the session's
 *   mark, the face's heading, the session's tag (a click opens it), Remove;
 * - `update`: the user's work, written into the node's state attr — an
 *   ordinary document change, so it is saved into the file;
 * - `act`: the reply, sent to that session as its next prompt, opening with
 *   a line naming the widget (kind, id, title, file), so the agent knows
 *   which of the widgets it placed was answered;
 * - `live`: whether the session can still take that reply;
 * - the reply row (a note with the answer, then replies to the session) and
 *   what became of the reply (./reply-status.tsx).
 *
 * An instance this build can't draw (a kind it doesn't know, a body the
 * schema refuses) shows as a line saying so, and stays in the file as it
 * was (the node keeps its source).
 */
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { useEffect, useMemo, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import type { EditorView } from "@tiptap/pm/view";
import { useTranslation } from "react-i18next";
import { Square, X } from "lucide-react";
import { OrbLoader } from "@notefig/ui/orb-loader";
import { sortEntriesChronologically } from "@notefig/shared/agent";
import type { Node as TiptapNode } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { cn } from "@notefig/ui/utils";
import { controlChordOf, runBlockControl, setControlKeys } from "../block-controls/controls";
import { ControlButton } from "../block-controls/control-button";
import { reactNodeView } from "../react-node-view";
import type { WidgetRendererOptions } from "../define-widget";
import { usePromptWidgetHost } from "../prompt/host-context";
import type { OpenIntent } from "@notefig/ui/open-intent";
import type { PromptWidgetHost, SessionOption } from "../prompt/host";
import { blobCardClass } from "../prompt/state";
import { SessionTag } from "../prompt/ui/session-button";
import { AnimatedHeight } from "../prompt/ui/animated-height";
import { inertPromptWidgets } from "../prompt/widgets-service";
import { composing, moveFromField, WIDGET_FIELD } from "./caret";
import { ReplyStatus, replyRunning } from "./reply-status";
import { agentWidgetKeysPlugin } from "./interactions";
import { widgetRemovalsPlugin } from "../prompt/interactions";
import type { AgentWidgetAttrs } from "./node";
import { AGENT_WIDGET_NOTE_LIMIT, type AgentWidgetKind } from "./kind";
import type { AgentWidgetFace } from "./face";

/**
 * Keys in the widget's own fields, which the editor never sees: the caret
 * moving through them and out (./caret.ts), and the block's chords, the
 * keys being on it while the caret is in it (../block-controls).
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

/** The line a reply opens with: which widget, in which document. */
function agentWidgetReplyHeading(args: {
  kind: string;
  widgetId: string;
  title: string;
  path: string;
}): string {
  return `[Widget ${args.kind} ${args.widgetId} ${JSON.stringify(args.title)} in ${args.path}]`;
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

/** Whether a task can still be prompted, as the host last answered; asked
 *  again whenever the task's row changes (it ended, it was removed). */
function useReachable(host: PromptWidgetHost, taskId: string | null, row: unknown): boolean {
  const [reachable, setReachable] = useState(true);
  useEffect(() => {
    if (!taskId) {
      setReachable(false);
      return;
    }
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

/** The card, as the prompt widget's: raised (its card's own colour, not
 *  the darker tint of a question waiting on an answer) while it asks or
 *  works, softened once settled. */
function cardClass(waiting: boolean, running: boolean, failed: boolean): string {
  if (running || waiting) return blobCardClass("running", false);
  return failed ? blobCardClass("error", false) : blobCardClass("done", false);
}

/**
 * The reply row, as the prompt widget's: under a rule, a line to type in,
 * sent by Enter. Hidden while the session works on it.
 */
function ReplyRow({
  value,
  onChange,
  placeholder,
  disabled,
  onSend,
  maxLength,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  disabled: boolean;
  /** Enter sends it. */
  onSend: () => void;
  /** The most it takes (a note is kept in the widget's state). */
  maxLength?: number;
}) {
  return (
    // The prompt widget's reply row (DraftRow), to the pixel: no padding
    // under the line, which is the draft's own height (1.5em).
    <div className="mt-1 flex items-start gap-1.5 border-t border-border/60 px-2.5 pt-1.5">
      <textarea
        rows={1}
        {...(disabled ? {} : { [WIDGET_FIELD]: "" })}
        aria-label={placeholder}
        maxLength={maxLength}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        data-agent-widget-reply=""
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
          // The Enter that confirms an input method's text is its own.
          if (composing(event.nativeEvent)) return;
          event.preventDefault();
          if (value.trim()) onSend();
        }}
        className="block min-h-[1.5em] min-w-0 flex-1 resize-none bg-transparent p-0 text-xs text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground disabled:opacity-60"
      />
    </div>
  );
}

/** The heading row's mark: the session's harness logo, in the tint the
 *  prompt widget's settled heading gives it. */
function WidgetMark({ harnessId }: { harnessId: string | undefined }) {
  const { HarnessLogo } = usePromptWidgetHost().slots;
  if (!harnessId) return null;
  return (
    <span className="flex shrink-0 items-center text-success/80">
      <HarnessLogo harnessId={harnessId} className="size-3" />
    </span>
  );
}

/** Remove, ending the heading row. */
function RemoveButton({ onRemove }: { onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <ControlButton aria-label={t("agentWidgetRemove")} title={t("agentWidgetRemove")} onClick={onRemove}>
      <X />
    </ControlButton>
  );
}

/** An instance this build can't draw: a line saying so, and Remove. */
function UnreadableWidget({ kind, onRemove }: { kind: string | null; onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <NodeViewWrapper
      data-agent-widget=""
      data-agent-widget-kind={kind ?? ""}
      data-control-scope=""
      contentEditable={false}
      className="not-prose my-1"
    >
      <div className={cn("flex items-center gap-2 rounded-lg border px-2 py-1 text-xs text-muted-foreground", blobCardClass("done", false))}>
        <span className="flex-1">{t("agentWidgetUnreadable")}</span>
        <RemoveButton onRemove={onRemove} />
      </div>
    </NodeViewWrapper>
  );
}

/**
 * What goes to the session: the answer (`act`, with the state it records)
 * and, once answered, replies typed in the reply row (`followUp`). Each
 * opens with the widget's heading line, and the widget follows the turn it
 * started.
 */
function useWidgetReply({
  props,
  widgetId,
  taskId,
  heading,
  title,
}: {
  props: NodeViewProps;
  widgetId: string;
  taskId: string;
  heading: string;
  /** The widget's title: what its round is listed by. */
  title: string;
}) {
  const host = usePromptWidgetHost();
  const { basePath, filePath, prompts } = props.extension.options as WidgetRendererOptions;
  const [draft, setDraft] = useState("");
  const send = (text: string, state?: unknown) => {
    const { turnId } = host.promptSession({ taskId, workspacePath: basePath, text: `${heading}\n\n${text}` });
    // Recorded as a prompt widget's round is, under the widget's id: what
    // it left once it settles is back after a reload, and it is listed
    // (by the widget's title and what was sent, not the heading the agent
    // reads) and jumped to as a prompt widget's round is.
    prompts.roundStarted({
      blobId: widgetId,
      taskId,
      turnId,
      workspacePath: basePath,
      documentPath: filePath,
      prompt: `${title}: ${text}`,
      typedPrompt: text,
    });
    setDraft("");
    writeAttrs(props, { ...(state === undefined ? {} : { state }), turnId, source: null });
  };
  return {
    draft,
    setDraft,
    act: (state: unknown, reply: string) => send(reply, state),
    followUp: () => send(draft.trim()),
  };
}

/** The heading row, one line, as the prompt widget's: the session's logo
 *  (the orb while the session works on a reply), the face's heading, then
 *  Stop while it works, the session's tag, and Remove once settled. */
function WidgetHeader({
  heading,
  harnessId,
  session,
  running,
  onStop,
  onOpenChat,
  onRemove,
}: {
  heading: ReactNode;
  harnessId: string | undefined;
  session: SessionOption | undefined;
  running: boolean;
  onStop: () => void;
  onOpenChat: (intent?: OpenIntent) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1.5 px-2 py-1">
      {running ? <OrbLoader state="connecting" className="text-muted-foreground" /> : <WidgetMark harnessId={harnessId} />}
      {heading}
      {running && (
        <ControlButton title={t("agentStop")} aria-label={t("agentStop")} onClick={onStop}>
          <Square className="fill-current" />
        </ControlButton>
      )}
      <SessionTag session={session} onOpenChat={onOpenChat} />
      {!running && <RemoveButton onRemove={onRemove} />}
    </div>
  );
}

/** What the reply row asks for: a note while the widget waits on the
 *  user, then a reply; nothing once the session is gone. */
function replyPlaceholder(live: boolean, waiting: boolean): string {
  if (!live) return "agentWidgetSessionEnded";
  return waiting ? "agentWidgetNote" : "promptBlobReply";
}

/** The reply row as the widget's moment wants it: while the widget waits,
 *  the note its answer takes along, and Enter answers (`onSubmit`, as the
 *  face's own submit, the note at the reply's end); once answered, Enter
 *  sends what is typed, as the prompt widget's does; nothing to type once
 *  the session is gone. */
function WidgetReplyRow({
  reply,
  live,
  waiting,
  onSubmit,
}: {
  reply: ReturnType<typeof useWidgetReply>;
  live: boolean;
  waiting: boolean;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ReplyRow
      value={reply.draft}
      onChange={reply.setDraft}
      placeholder={t(replyPlaceholder(live, waiting))}
      disabled={!live}
      onSend={waiting ? onSubmit : reply.followUp}
      maxLength={waiting ? AGENT_WIDGET_NOTE_LIMIT : undefined}
    />
  );
}

type Readable = {
  props: NodeViewProps;
  attrs: AgentWidgetAttrs & { kind: string; widgetId: string; taskId: string };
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
  const { kind: name, widgetId, taskId } = attrs;
  if (!kind || !face || !data?.success || !name || !widgetId || !taskId) {
    return <UnreadableWidget kind={name} onRemove={() => props.deleteNode()} />;
  }
  const state = kind.state.safeParse(attrs.state ?? undefined);
  return (
    <ReadableWidget
      props={props}
      attrs={{ ...attrs, kind: name, widgetId, taskId }}
      face={face}
      title={kind.title(data.data as never)}
      data={data.data}
      state={state.success ? state.data : null}
    />
  );
}

/**
 * Where the widget's round stands: the round as recorded (what it left,
 * back after a reload, as a prompt widget's is), its turn's live rows, and
 * whether its session can still take a reply.
 */
function useWidgetRoundState(host: PromptWidgetHost, taskId: string, turnId: string | null) {
  // The round of the turn its file names, never another's: the file is
  // what the widget is (a copy, or a file put back to an older answer,
  // shows its own; one naming none was never acted on).
  const stored = host.useStoredRound(turnId);
  const round = host.useRound({ turnId, taskId });
  const live = useReachable(host, taskId, round.task);
  const entries = useMemo(() => sortEntriesChronologically(round.entries), [round.entries]);
  const acted = turnId !== null;
  return {
    stored,
    round,
    entries,
    live,
    acted,
    running: acted && replyRunning(round.turn),
    failed: (round.turn?.status ?? stored?.status) === "error",
  };
}

function ReadableWidget({ props, attrs, face, title, data, state }: Readable) {
  const { t } = useTranslation();
  const host = usePromptWidgetHost();
  const { filePath, basePath } = props.extension.options as WidgetRendererOptions;
  const { widgetId, taskId } = attrs;
  const session = host.useSessionList(basePath).find((each) => each.taskId === taskId);
  const { stored, round, entries, live, acted, running, failed } = useWidgetRoundState(host, taskId, attrs.turnId);
  const reply = useWidgetReply({
    props,
    widgetId,
    taskId,
    title,
    heading: agentWidgetReplyHeading({
      kind: attrs.kind,
      widgetId,
      title,
      path: host.toRelativePath(basePath, filePath) ?? filePath,
    }),
  });

  const harnessId = round.task?.harnessId ?? session?.harnessId;
  const waiting = face.waiting(state as never);
  const header = (heading: ReactNode) => (
    <WidgetHeader
      heading={heading}
      harnessId={harnessId}
      running={running}
      onStop={() => host.cancelTask(taskId)}
      session={session}
      onOpenChat={(intent) => host.openAgentTab(taskId, intent)}
      onRemove={() => props.deleteNode()}
    />
  );
  const submit = () => {
    if (!live) return;
    const answered = face.submit(data as never, state as never, reply.draft);
    reply.act(answered.state, answered.reply);
  };
  const composer = running ? null : <WidgetReplyRow reply={reply} live={live} waiting={waiting} onSubmit={submit} />;
  const { Face } = face;
  return (
    // not-prose: the widget is chrome in the document's flow, in the
    // widgets' type, as the prompt widget is. Its controls are numbered
    // here; the keys go on the node around it (./interactions.ts).
    <NodeViewWrapper
      data-agent-widget={widgetId}
      data-agent-widget-kind={attrs.kind}
      // What a jump to one of its rounds reveals (the Everything list).
      data-blob-id={widgetId}
      data-control-scope=""
      contentEditable={false}
      className="not-prose my-1"
      {...caretHandlers(props.editor.view, props.getPos)}
    >
      {/* Its height glides as it changes (the form going, the reply
          coming in), as the prompt widget's card does. */}
      <AnimatedHeight className="rounded-lg">
        <section
          aria-label={t(face.label)}
          className={cn("flex flex-col rounded-lg border text-foreground", cardClass(waiting, running, failed))}
        >
          <Face
            data={data as never}
            state={state as never}
            update={((next: unknown) => writeAttrs(props, { state: next, source: null })) as never}
            act={reply.act as never}
            live={live}
            header={header}
            note={reply.draft}
            composer={composer}
            reply={
              acted && (
                <ReplyStatus
                  taskId={taskId}
                  turn={round.turn}
                  entries={entries}
                  permissions={round.pendingPermissions}
                  stored={stored}
                />
              )
            }
          />
        </section>
      </AnimatedHeight>
    </NodeViewWrapper>
  );
}

/**
 * The renderer half for one kind's node (`base`, ./node.ts): the node view
 * drawing its instances with the kind's face, and the kind's keys. With
 * `kind` null, the fallback node's: a line saying this build can't draw
 * it, and Remove.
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
      const { prompts } = this.options;
      const roundOf = (node: PMNode) => {
        const { widgetId, turnId } = node.attrs as Record<string, string | null>;
        return widgetId && turnId ? { blobId: widgetId, turnId } : null;
      };
      return [
        agentWidgetKeysPlugin(base.name),
        // Gone from the document, it leaves its round (no longer listed as
        // speaking); back (an undo), it is on it again.
        widgetRemovalsPlugin({
          matches: (node) => node.type.name === base.name,
          // By its round, not its id alone: a copy acted on is a round of
          // its own, left when the copy goes though the original stays.
          idOf: (node) => {
            const round = roundOf(node);
            return round && `${round.blobId}:${round.turnId}`;
          },
          removed: (node) => {
            const round = roundOf(node);
            if (round) prompts.roundLeft(round);
          },
          returned: (node) => {
            const round = roundOf(node);
            if (round) prompts.roundReturned(round);
          },
        }),
      ];
    },

    addNodeView() {
      // Its controls are the user's: no event in it is the editor's to
      // take (a click selecting the block would pull focus out of a
      // field). The block is still selected by the keys, as any atom is.
      return reactNodeView(View, { stopEvent: () => true });
    },
  });
}
