/**
 * The proposal (MET-322) as an editor widget of its own: its definition
 * (./kind.ts) and its face (./face.tsx), put together by the agent
 * widgets' primitive, which brings everything they share.
 */
import { createAgentWidget } from "../../create-agent-widget";
import { ProposalFace } from "./face";
import { proposalKind } from "./kind";

export const proposalWidget = createAgentWidget(proposalKind, {
  label: "agentWidgetProposal",
  Face: ProposalFace,
  waiting: (state) => !state?.decision,
  i18nKeys: [
    "agentWidgetProposal",
    "proposalAccept",
    "proposalAddTag",
    "proposalDecline",
    "proposalNoteLabel",
    "proposalRemoveTag",
  ],
});
