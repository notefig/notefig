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
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { agentWidgetKind } from "@notefig/shared/agent";
import { reactNodeView } from "../react-node-view";
import type { WidgetRendererOptions } from "../define-widget";
import { usePromptWidgetHost } from "../prompt/host-context";
import type { PromptWidgetHost } from "../prompt/host";
import { SessionTag } from "../prompt/ui/session-button";
import { inertPromptWidgets } from "../prompt/widgets-service";
import { AgentWidgetNodeBase, type AgentWidgetAttrs } from "./node";
import { AGENT_WIDGET_FACES } from "./kinds";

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

function AgentWidgetView({ node, updateAttributes, deleteNode, extension }: NodeViewProps) {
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
    <button
      type="button"
      aria-label={t("agentWidgetRemove")}
      title={t("agentWidgetRemove")}
      onClick={() => deleteNode()}
      className="flex size-[1.375rem] shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <X aria-hidden className="size-3.5" />
    </button>
  );

  if (!kind || !face || !data?.success || !attrs.widgetId || !attrs.taskId) {
    return (
      <NodeViewWrapper data-agent-widget="" data-agent-widget-kind={attrs.kind ?? ""} contentEditable={false}>
        <div className="my-2 flex items-center gap-2 rounded-[10px] border border-border/60 bg-muted/30 px-3.5 py-2 text-[0.8125rem] text-muted-foreground">
          <span className="flex-1">{t("agentWidgetUnreadable")}</span>
          {remove}
        </div>
      </NodeViewWrapper>
    );
  }

  const { widgetId, taskId } = attrs;
  const session = sessions.find((each) => each.taskId === taskId);
  const header = (extra?: ReactNode) => (
    <div className="flex h-[1.375rem] min-w-0 items-center gap-2 text-xs text-muted-foreground">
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
    host.promptSession({ taskId, workspacePath: basePath, text: `${heading}\n\n${reply}` });
    update(next);
  };
  const { Face } = face;
  return (
    <NodeViewWrapper
      data-agent-widget={widgetId}
      data-agent-widget-kind={attrs.kind}
      contentEditable={false}
    >
      <section className="my-2 flex flex-col rounded-[10px] border border-border/60 bg-muted/30 px-3.5 py-2.5 text-foreground">
        <Face
          data={data.data as never}
          state={(state?.success ? state.data : null) as never}
          update={update as never}
          act={act as never}
          live={live}
          header={header}
        />
      </section>
    </NodeViewWrapper>
  );
}

export const AgentWidgetNode = AgentWidgetNodeBase.extend<WidgetRendererOptions>({
  addOptions() {
    return { filePath: "", basePath: "", prompts: inertPromptWidgets() };
  },

  addNodeView() {
    // Its controls are the user's: no event in it is the editor's to take
    // (a click selecting the block would pull focus out of a field). The
    // block is still selected by the keys, as any atom is.
    return reactNodeView(AgentWidgetView, { stopEvent: () => true });
  },
});
