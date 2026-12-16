/**
 * The renderer half of the one agent-widget node (./node.ts): a React node
 * view that draws any kind. It reads the instance from its attrs, checks
 * them against the kind's schemas (@notefig/shared/agent, AGENT_WIDGET_KINDS),
 * and hands the face (./kinds) what every kind gets the same way:
 *
 * - the header: which session placed it, which a click opens, and Remove;
 * - `update`: the user's work, written into the node's state attr — an
 *   ordinary document change, so it is saved into the file;
 * - `act`: the reply, sent to that session as its next prompt, opening with
 *   a line naming the widget (kind, id, title, file), so the agent knows
 *   which of the widgets it placed was answered;
 * - `live`: whether the session can still take that reply.
 *
 * An instance this build can't draw (a kind it doesn't know, a body the
 * schema refuses) shows as a line saying so, and stays in the file as it
 * was (the node keeps its source).
 */
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { useEffect, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import type { EditorView } from "@tiptap/pm/view";
import { controlChordOf, runBlockControl, setControlKeys } from "../block-controls/controls";
import { moveFromField } from "./caret";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { agentWidgetKind } from "@notefig/shared/agent";
import { reactNodeView } from "../react-node-view";
import type { WidgetRendererOptions } from "../define-widget";
import { usePromptWidgetHost } from "../prompt/host-context";
import type { PromptWidgetHost } from "../prompt/host";
import { SessionTag } from "../prompt/ui/session-button";
import { ControlButton } from "../block-controls/control-button";
import { cn } from "@notefig/ui/utils";
import { ReplyStatus } from "./reply-status";
import { agentWidgetKeysPlugin } from "./interactions";
import { inertPromptWidgets } from "../prompt/widgets-service";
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

/** The card every kind sits in. */
const CARD = "rounded-lg border border-border/60 bg-muted/30 pl-3";

/** The line a reply opens with: which widget, in which document. */
export function agentWidgetReplyHeading(args: {
  kind: string;
  widgetId: string;
  title: string;
  path: string;
}): string {
  return `[Widget ${args.kind} ${args.widgetId} ${JSON.stringify(args.title)} in ${args.path}]`;
}

/** Whether a task can still be prompted, as the host last answered. */
function useReachable(host: PromptWidgetHost, taskId: string | null): boolean {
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
  }, [host, taskId]);
  return reachable;
}

function AgentWidgetView({ node, updateAttributes, deleteNode, extension, editor, getPos }: NodeViewProps) {
  const { t } = useTranslation();
  const host = usePromptWidgetHost();
  const { filePath, basePath } = extension.options as WidgetRendererOptions;
  const attrs = node.attrs as AgentWidgetAttrs;
  const sessions = host.useSessionList(basePath);
  const live = useReachable(host, attrs.taskId);

  const kind = attrs.kind ? agentWidgetKind(attrs.kind) : null;
  const data = kind?.data.safeParse(attrs.data);
  const state = kind?.state.safeParse(attrs.state ?? undefined);
  const face = attrs.kind ? AGENT_WIDGET_FACES[attrs.kind as keyof typeof AGENT_WIDGET_FACES] : undefined;

  const remove = (
    <ControlButton aria-label={t("agentWidgetRemove")} title={t("agentWidgetRemove")} onClick={() => deleteNode()}>
      <X />
    </ControlButton>
  );

  if (!kind || !face || !data?.success || !attrs.widgetId || !attrs.taskId) {
    return (
      <NodeViewWrapper
        data-agent-widget=""
        data-agent-widget-kind={attrs.kind ?? ""}
        data-control-scope=""
        contentEditable={false}
        className="not-prose my-1"
      >
        <div className={cn(CARD, "flex items-center gap-2 py-1.5 pr-1.5 text-xs text-muted-foreground")}>
          <span className="flex-1">{t("agentWidgetUnreadable")}</span>
          {remove}
        </div>
      </NodeViewWrapper>
    );
  }

  const { widgetId, taskId } = attrs;
  const session = sessions.find((each) => each.taskId === taskId);
  const header = (extra?: ReactNode) => (
    <div className="-mr-1.5 flex h-5 min-w-0 items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
      <SessionTag
        session={session}
        onOpenChat={(intent) => host.openAgentTab(taskId, intent)}
        className="-ml-1"
      />
      <span className="min-w-0 flex-1 truncate">
        {t("agentWidgetFrom", { kind: t(face.label), session: session?.title ?? "" })}
      </span>
      {extra}
      {remove}
    </div>
  );
  const update = (next: unknown) => updateAttributes({ state: next, source: null });
  const act = (next: unknown, reply: string) => {
    const path = host.toRelativePath(basePath, filePath) ?? filePath;
    const heading = agentWidgetReplyHeading({
      kind: attrs.kind!,
      widgetId,
      title: kind.title(data.data),
      path,
    });
    const { turnId } = host.promptSession({ taskId, workspacePath: basePath, text: `${heading}\n\n${reply}` });
    updateAttributes({ state: next, turnId, source: null });
  };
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
      {...caretHandlers(editor.view, getPos)}
    >
      <section className={cn(CARD, "flex flex-col pt-1.5 pb-2 pr-3 text-foreground")}>
        <Face
          data={data.data as never}
          state={(state?.success ? state.data : null) as never}
          update={update as never}
          act={act as never}
          live={live}
          header={header}
          reply={<ReplyStatus taskId={taskId} turnId={attrs.turnId} />}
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
