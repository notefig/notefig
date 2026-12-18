/**
 * The widgets an agent places in a document (MET-322): one editor widget
 * per kind (./kinds), each made with `createAgentWidget`
 * (./create-agent-widget.ts), and the fallback for a kind this build
 * doesn't have.
 */
import { createUnknownAgentWidget } from "./create-agent-widget";

export { AGENT_WIDGETS } from "./kinds";
export const unknownAgentWidget = createUnknownAgentWidget();
