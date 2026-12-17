/**
 * The faces of the agent widget kinds, keyed as AGENT_WIDGET_KINDS
 * (@notefig/shared/agent) is: the one node view (../node-view.tsx) draws an
 * instance with the face of its kind. A kind in the shared table without a
 * face here fails to typecheck.
 */
import type { AgentWidgetKindName, ProposalState } from "@notefig/shared/agent";
import type { AgentWidgetFace } from "../face";
import { ProposalFace } from "./proposal/face";

export const AGENT_WIDGET_FACES: Record<AgentWidgetKindName, AgentWidgetFace<never, never>> = {
  proposal: {
    label: "agentWidgetProposal",
    Face: ProposalFace as AgentWidgetFace<never, never>["Face"],
    waiting: ((state: ProposalState | null) => !state?.decision) as AgentWidgetFace<never, never>["waiting"],
  },
};

/** The translation keys the faces' shared chrome and the kinds resolve
 *  (see ../../prompt/i18n-keys.ts for why the app asserts them). */
export const AGENT_WIDGET_I18N_KEYS = [
  "agentWidgetRemove",
  "agentWidgetUnreadable",
  "agentWidgetQueued",
  "agentWidgetStopped",
  "agentWidgetFailed",
  "agentStop",
  "agentWidgetProposal",
  "proposalAccept",
  "proposalAddTag",
  "proposalDecline",
  "proposalNote",
  "proposalNoteLabel",
  "proposalRemoveTag",
  "proposalSent",
  "proposalSessionEnded",
  "proposalYourNote",
] as const;
