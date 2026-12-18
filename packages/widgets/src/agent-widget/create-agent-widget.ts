/**
 * The primitive every kind of agent widget (MET-322) is made with: its own
 * editor widget (../define-widget.ts) — its own node, markdown form and
 * node view — from what is the kind's alone (its definition and its face).
 * Everything shared lives behind this: the comment format
 * (./marker-codec.ts), the node and its parsing (./node.ts), and the node
 * view (./node-view.tsx), which draws the widget with the interaction
 * widgets' engine — the prompt widget's card, heading rows, reply draft,
 * round, Stop and session — the face as its head. A kind's folder holds
 * what is its own:
 *
 *     export const proposalWidget = createAgentWidget(proposalKind, {
 *       label: "agentWidgetProposal",
 *       Face: ProposalFace,
 *       waiting: (state) => !state?.decision,
 *       submit: (data, state, note) => answerProposal(data, state, true, note),
 *     });
 */
import { defineEditorWidget, type EditorWidgetDefinition } from "../define-widget";
import type { AgentWidgetFace } from "./face";
import type { AgentWidgetKind } from "./kind";
import { parseAgentWidgetData, serializeAgentWidget, stripAgentWidgets, type AgentWidgetMarker } from "./marker-codec";
import { createAgentWidgetBase } from "./node";
import { createAgentWidgetView } from "./node-view";
import { interactionMinimapSource } from "../prompt/minimap";
import type { Node as PMNode } from "@tiptap/pm/model";

/** A kind's editor widget, and the kind it is (for the placing tool). */
export type AgentWidgetDefinition = EditorWidgetDefinition & {
  kind: AgentWidgetKind<never, never>;
  /** The translation keys its face resolves, beyond the shared chrome's. */
  i18nKeys: readonly string[];
};

const codec = {
  serialize: (marker: unknown) => serializeAgentWidget(marker as AgentWidgetMarker),
  parse: (text: string) => {
    const inner = /^<!--([\s\S]*)-->$/.exec(text.trim());
    return inner ? parseAgentWidgetData(inner[1]) : null;
  },
  strip: stripAgentWidgets,
};

export function createAgentWidget<Data, State>(
  kind: AgentWidgetKind<Data, State>,
  face: AgentWidgetFace<Data, State> & { i18nKeys?: readonly string[] },
): AgentWidgetDefinition {
  const base = createAgentWidgetBase(kind.kind);
  const erasedKind = kind as unknown as AgentWidgetKind<never, never>;
  return {
    ...defineEditorWidget({
      name: base.name,
      base,
      view: createAgentWidgetView(base, erasedKind, face as unknown as AgentWidgetFace<never, never>),
      codec,
      // The prompt widget's dot, titled as the widget's heading is; it needs
      // the user's answer while the widget waits on it.
      minimap: (services) =>
        interactionMinimapSource(services, {
          title: (node) => readable(kind, node)?.title ?? null,
          waits: (node) => {
            const read = readable(kind, node);
            return !!read && face.waiting(read.state);
          },
        }),
    }),
    kind: erasedKind,
    i18nKeys: face.i18nKeys ?? [],
  };
}

/** A node of the kind as its dot reads it, or null when it can't be read
 *  (the widget draws as unreadable, and has no dot). */
function readable<Data, State>(
  kind: AgentWidgetKind<Data, State>,
  node: PMNode,
): { title: string; state: State | null } | null {
  const data = kind.data.safeParse(node.attrs.data);
  if (!data.success || !node.attrs.blobId) return null;
  const state = kind.state.safeParse(node.attrs.state ?? undefined);
  return { title: kind.title(data.data), state: state.success ? state.data : null };
}

/** The widget a comment naming a kind this build doesn't have becomes:
 *  drawn as a line saying so, and kept in the file byte for byte. */
export function createUnknownAgentWidget(): EditorWidgetDefinition {
  const base = createAgentWidgetBase(null);
  return defineEditorWidget({ name: base.name, base, view: createAgentWidgetView(base, null, null), codec });
}
