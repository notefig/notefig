/**
 * The renderer half of the one agent-widget node (./node.ts): a React node
 * view that draws any kind. It reads the instance from its attrs, checks
 * them against the kind's schemas (@notefig/shared/agent, AGENT_WIDGET_KINDS),
 * and hands the face (./kinds) what every kind gets the same way:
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
import { AGENT_WIDGET_LIMITS, agentWidgetKind, sortEntriesChronologically } from "@notefig/shared/agent";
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
import { inertPromptWidgets } from "../prompt/widgets-service";
import { composing, moveFromField, WIDGET_FIELD } from "./caret";
import { ReplyStatus, replyRunning } from "./reply-status";
import { agentWidgetKeysPlugin } from "./interactions";
import { AgentWidgetNodeBase, type AgentWidgetAttrs } from "./node";
import { AGENT_WIDGET_FACES } from "./kinds";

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
export function agentWidgetReplyHeading(args: {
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

/** The heading row's mark: the session's harness logo, tinted as the
 *  prompt widget tints it: a question's while it waits on the user, an
 *  answer's once settled. */
function WidgetMark({ harnessId, waiting }: { harnessId: string | undefined; waiting: boolean }) {
  const { HarnessLogo } = usePromptWidgetHost().slots;
  if (!harnessId) return null;
  return (
    <span className={cn("flex shrink-0 items-center", waiting ? "text-primary" : "text-success/80")}>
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
  taskId,
  heading,
}: {
  props: NodeViewProps;
  taskId: string;
  heading: string;
}) {
  const host = usePromptWidgetHost();
  const { basePath } = props.extension.options as WidgetRendererOptions;
  const [draft, setDraft] = useState("");
  // What was sent, for the running row's second line until the agent's
  // own words arrive, as the prompt widget shows its sent prompt.
  const [sent, setSent] = useState<string | null>(null);
  const send = (text: string, state?: unknown) => {
    const { turnId } = host.promptSession({ taskId, workspacePath: basePath, text: `${heading}\n\n${text}` });
    setDraft("");
    setSent(text);
    writeAttrs(props, { ...(state === undefined ? {} : { state }), turnId, source: null });
  };
  return {
    sent,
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
  waiting,
  running,
  onStop,
  onOpenChat,
  onRemove,
}: {
  heading: ReactNode;
  harnessId: string | undefined;
  session: SessionOption | undefined;
  waiting: boolean;
  running: boolean;
  onStop: () => void;
  onOpenChat: (intent?: OpenIntent) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1.5 px-2 py-1">
      {running ? <OrbLoader state="connecting" className="text-muted-foreground" /> : <WidgetMark harnessId={harnessId} waiting={waiting} />}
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
  if (!live) return "proposalSessionEnded";
  return waiting ? "proposalNote" : "promptBlobReply";
}

/** The reply row as the widget's moment wants it: Enter sends what is
 *  typed, as the prompt widget's does. While the widget waits, it is also
 *  the note an answer takes along; nothing to type once the session is gone. */
function WidgetReplyRow({
  reply,
  live,
  waiting,
}: {
  reply: ReturnType<typeof useWidgetReply>;
  live: boolean;
  waiting: boolean;
}) {
  const { t } = useTranslation();
  return (
    <ReplyRow
      value={reply.draft}
      onChange={reply.setDraft}
      placeholder={t(replyPlaceholder(live, waiting))}
      disabled={!live}
      onSend={reply.followUp}
      maxLength={waiting ? AGENT_WIDGET_LIMITS.note : undefined}
    />
  );
}

type Readable = {
  props: NodeViewProps;
  attrs: AgentWidgetAttrs & { kind: string; widgetId: string; taskId: string };
  face: (typeof AGENT_WIDGET_FACES)[keyof typeof AGENT_WIDGET_FACES];
  title: string;
  data: unknown;
  state: unknown;
};

function AgentWidgetView(props: NodeViewProps) {
  const attrs = props.node.attrs as AgentWidgetAttrs;
  const kind = attrs.kind ? agentWidgetKind(attrs.kind) : null;
  const data = kind?.data.safeParse(attrs.data);
  const face = attrs.kind ? AGENT_WIDGET_FACES[attrs.kind as keyof typeof AGENT_WIDGET_FACES] : undefined;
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
      title={kind.title(data.data)}
      data={data.data}
      state={state.success ? state.data : null}
    />
  );
}

function ReadableWidget({ props, attrs, face, title, data, state }: Readable) {
  const { t } = useTranslation();
  const host = usePromptWidgetHost();
  const { filePath, basePath } = props.extension.options as WidgetRendererOptions;
  const { widgetId, taskId } = attrs;
  const session = host.useSessionList(basePath).find((each) => each.taskId === taskId);
  const round = host.useRound({ turnId: attrs.turnId, taskId });
  const live = useReachable(host, taskId, round.task);
  const entries = useMemo(() => sortEntriesChronologically(round.entries), [round.entries]);
  const reply = useWidgetReply({
    props,
    taskId,
    heading: agentWidgetReplyHeading({
      kind: attrs.kind,
      widgetId,
      title,
      path: host.toRelativePath(basePath, filePath) ?? filePath,
    }),
  });

  const harnessId = round.task?.harnessId ?? session?.harnessId;
  const acted = attrs.turnId !== null;
  const running = acted && replyRunning(round.turn);
  const waiting = face.waiting(state as never);
  const header = (heading: ReactNode) => (
    <WidgetHeader
      heading={heading}
      harnessId={harnessId}
      waiting={waiting}
      running={running}
      onStop={() => host.cancelTask(taskId)}
      session={session}
      onOpenChat={(intent) => host.openAgentTab(taskId, intent)}
      onRemove={() => props.deleteNode()}
    />
  );
  const composer = running ? null : <WidgetReplyRow reply={reply} live={live} waiting={waiting} />;
  const { Face } = face;
  return (
    // not-prose: the widget is chrome in the document's flow, in the
    // widgets' type, as the prompt widget is. Its controls are numbered
    // here; the keys go on the node around it (./interactions.ts).
    <NodeViewWrapper
      data-agent-widget={widgetId}
      data-agent-widget-kind={attrs.kind}
      data-control-scope=""
      contentEditable={false}
      className="not-prose my-1"
      {...caretHandlers(props.editor.view, props.getPos)}
    >
      <section
        aria-label={t(face.label)}
        className={cn("flex flex-col rounded-lg border text-foreground", cardClass(waiting, running, round.turn?.status === "error"))}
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
                sent={reply.sent}
              />
            )
          }
        />
      </section>
    </NodeViewWrapper>
  );
}

export const AgentWidgetNode = AgentWidgetNodeBase.extend<WidgetRendererOptions>({
  addOptions() {
    return { filePath: "", basePath: "", prompts: inertPromptWidgets() };
  },

  addProseMirrorPlugins() {
    return [agentWidgetKeysPlugin()];
  },

  addNodeView() {
    // Its controls are the user's: no event in it is the editor's to take
    // (a click selecting the block would pull focus out of a field). The
    // block is still selected by the keys, as any atom is.
    return reactNodeView(AgentWidgetView, { stopEvent: () => true });
  },
});
