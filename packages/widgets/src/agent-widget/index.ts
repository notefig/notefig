/**
 * The widgets an agent places in a document (MET-322), assembled per the
 * protocol in ../define-widget.ts: one node for every kind, whose faces
 * live in ./kinds and whose schemas in @notefig/shared/agent.
 */
import { defineEditorWidget } from "../define-widget";
import { AgentWidgetNodeBase, AGENT_WIDGET_NODE_NAME } from "./node";
import { AgentWidgetNode } from "./node-view";
import { parseAgentWidgetData, serializeAgentWidget, stripAgentWidgets, type AgentWidgetMarker } from "./marker-codec";

export const agentWidget = defineEditorWidget({
  name: AGENT_WIDGET_NODE_NAME,
  base: AgentWidgetNodeBase,
  view: AgentWidgetNode,
  codec: {
    serialize: (marker) => serializeAgentWidget(marker as AgentWidgetMarker),
    parse: (text) => {
      const inner = /^<!--([\s\S]*)-->$/.exec(text.trim());
      return inner ? parseAgentWidgetData(inner[1]) : null;
    },
    strip: stripAgentWidgets,
  },
});
