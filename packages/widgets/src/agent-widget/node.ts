/**
 * The worker-safe half (schema + markdown) of the agent widgets (MET-322),
 * per rule 1 of the widget protocol (../define-widget.ts). Each kind is a
 * node of its own (`agentWidgetNodeName(kind)`), made by
 * `createAgentWidgetBase`: the same attrs, the same file form, its own
 * name, so a kind is developed as its own editor widget while the comment
 * format and the parsing stay one. A comment naming a kind this build
 * doesn't have becomes the fallback node (`UNKNOWN_AGENT_WIDGET`), kept
 * byte for byte.
 *
 * Attrs are the comment's parts (./marker-codec.ts). `source` is the
 * comment's text as read from the file, kept until the widget changes: an
 * untouched widget is written back byte for byte (no churn on a file the
 * agent formatted its own way), and one whose body this build can't read
 * stays in the file as it was, never lost to a save.
 */
import { Node } from "@tiptap/core";
import {
  agentWidgetKindOf,
  isAgentWidgetData,
  parseAgentWidgetData,
  serializeAgentWidget,
} from "./marker-codec";
import { replaceComments } from "../comment-markers";

/** The schema group every agent widget's node is in: what tells one apart
 *  from the document's other nodes, whatever its kind. */
export const AGENT_WIDGET_GROUP = "agentWidget";

/** The node a kind's instances are: `agentWidgetProposal` for "proposal". */
export function agentWidgetNodeName(kind: string): string {
  const camel = kind.replace(/[-_]+([a-z0-9])/g, (_, char: string) => char.toUpperCase());
  return `agentWidget${camel.charAt(0).toUpperCase()}${camel.slice(1)}`;
}

/** The node a comment naming a kind this build doesn't have becomes. */
export const UNKNOWN_AGENT_WIDGET = "agentWidgetUnknown";

/** Whether a node is an agent widget, of any kind. */
export function isAgentWidgetNode(node: { type: { spec: { group?: string } } } | null | undefined): boolean {
  return node?.type.spec.group?.split(" ").includes(AGENT_WIDGET_GROUP) ?? false;
}

export interface AgentWidgetAttrs {
  kind: string | null;
  widgetId: string | null;
  taskId: string | null;
  /** The turn the user's reply started (./marker-codec.ts). */
  turnId: string | null;
  data: Record<string, unknown> | null;
  state: Record<string, unknown> | null;
  /** The comment's inner text as read; null once the widget changed. */
  source: string | null;
}

/** The attrs a comment's inner text reads as: its parts, or only its
 *  source (and the kind its head names) when the body isn't readable. */
export function agentWidgetAttrs(source: string): AgentWidgetAttrs {
  const marker = parseAgentWidgetData(source);
  return {
    kind: marker?.kind ?? agentWidgetKindOf(source),
    widgetId: marker?.id ?? null,
    taskId: marker?.taskId ?? null,
    turnId: marker?.turnId ?? null,
    data: marker?.data ?? null,
    state: marker?.state ?? null,
    source,
  };
}

/** The comment a widget writes into the file. */
export function agentWidgetComment(attrs: AgentWidgetAttrs): string | null {
  if (attrs.source !== null) return `<!--${attrs.source}-->`;
  const { kind, widgetId, taskId, turnId, data, state } = attrs;
  if (!kind || !widgetId || !taskId || !data) return null;
  return serializeAgentWidget({ kind, id: widgetId, taskId, turnId, data, state });
}

/** The element a comment becomes before ProseMirror's parser sees it (and
 *  what a copy carries): its kind, and its text whole. */
const ELEMENT = "agent-widget";

/**
 * The worker-safe node for `kind`'s instances, or with `kind` null, the
 * fallback for any kind this build doesn't have. A kind's node takes the
 * comments naming it, at a higher priority than the fallback, which takes
 * the rest.
 */
export function createAgentWidgetBase(kind: string | null): Node {
  return Node.create({
    name: kind === null ? UNKNOWN_AGENT_WIDGET : agentWidgetNodeName(kind),
    group: `block ${AGENT_WIDGET_GROUP}`,
    atom: true,
    selectable: true,
    draggable: false,
    allowGapCursor: true,
    indexed: true,

    addAttributes() {
      return {
        kind: { default: kind },
        widgetId: { default: null },
        taskId: { default: null },
        turnId: { default: null },
        data: { default: null },
        state: { default: null },
        source: { default: null },
      };
    },

    parseHTML() {
      // Markdown's comments are rewritten into this element by the parse
      // hook below; the clipboard's copy carries the same comment text.
      return [
        {
          tag: kind === null ? `div[data-type="${ELEMENT}"]` : `div[data-type="${ELEMENT}"][data-kind="${kind}"]`,
          priority: kind === null ? 40 : 60,
          getAttrs: (element) => {
            const source = element.getAttribute("data-source");
            return source === null ? false : agentWidgetAttrs(source);
          },
        },
      ];
    },

    renderHTML({ node }) {
      const attrs = node.attrs as AgentWidgetAttrs;
      const comment = agentWidgetComment(attrs);
      const source = comment ? comment.slice(4, -3) : "";
      return ["div", { "data-type": ELEMENT, "data-kind": attrs.kind ?? "", "data-source": source }];
    },

    addStorage() {
      return {
        markdown: {
          serialize(
            state: { text: (s: string, escape?: boolean) => void; closeBlock: (node: unknown) => void },
            node: { attrs: AgentWidgetAttrs },
          ) {
            const comment = agentWidgetComment(node.attrs);
            if (!comment) return;
            // Line by line, each with its container's prefix (a list
            // item's indent, a quote's "> "): written whole, only the first
            // line got one, and inside a list the comment then never
            // closed, taking the rest of the file with it on the next load.
            state.text(comment, false);
            state.closeBlock(node);
          },
          parse: {
            // Every kind's node runs this; the first rewrites every one of
            // our comments, whatever its kind, and the rest find none left.
            updateDOM(element: HTMLElement) {
              replaceAgentWidgetComments(element);
            },
          },
        },
      };
    },
  });
}

/** Rewrite our comments into the element `parseHTML` matches, before
 *  ProseMirror's parser drops every comment it meets. */
function replaceAgentWidgetComments(element: HTMLElement): void {
  replaceComments(element, (data, doc) => {
    if (!isAgentWidgetData(data)) return null;
    const replacement = doc.createElement("div");
    replacement.setAttribute("data-type", ELEMENT);
    replacement.setAttribute("data-kind", agentWidgetKindOf(data) ?? "");
    replacement.setAttribute("data-source", data);
    return replacement;
  });
}
