/**
 * The proposal (MET-322) as an editor widget of its own: its definition
 * (./kind.ts) and its face (./face.tsx), put together by the agent
 * widgets' primitive, which brings everything they share.
 */
import { createAgentWidget } from "../../create-agent-widget";
import { answerProposal } from "./answer";
import { ProposalFace } from "./face";
import { proposalKind } from "./kind";

export const proposalWidget = createAgentWidget(proposalKind, {
  label: "agentWidgetProposal",
  Face: ProposalFace,
  waiting: (state) => !state?.decision,
  // Enter in the reply draft is Accept, with what was typed at its end.
  submit: (data, state, note) => answerProposal(data, state, true, note),
  // A sent answer taken back: open again, with the edits it had.
  reopen: (state) => ({ values: state.values }),
  i18nKeys: [
    "agentWidgetProposal",
    "proposalAccept",
    "proposalAddTag",
    "proposalDecline",
    "proposalRemoveTag",
  ],
});
