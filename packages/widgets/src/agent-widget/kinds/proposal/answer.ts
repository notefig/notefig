/**
 * A proposal's values and the reply its answer sends — pure, so the face
 * and its tests share one reading.
 */
import type { AgentWidgetAnswer } from "../../face";
import {
  PROPOSAL_LIMITS,
  proposalValueFits,
  type ProposalData,
  type ProposalField,
  type ProposalState,
  type ProposalValue,
} from "./kind";

/** Each field's value now: the user's, where it still fits the field (a
 *  file edited by hand can hold anything), else the agent's. */
export function proposalValues(
  fields: readonly ProposalField[],
  state: ProposalState | null,
): ProposalValue[] {
  return fields.map((field, index) => {
    const value = state?.values?.[index];
    return value !== undefined && proposalValueFits(field, value) ? value : field.value;
  });
}

function sameProposalValue(a: ProposalValue, b: ProposalValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => item === b[index]);
  }
  return a === b;
}

/** A value as text: tags comma-separated, a number with its unit. */
export function formatProposalValue(
  field: Pick<ProposalField, "unit">,
  value: ProposalValue,
): string {
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "number") return field.unit ? `${value} ${field.unit}` : String(value);
  return value;
}

/**
 * The reply an answer sends (after the widget's own heading line, which the
 * node view writes). Accepted: every field as it now stands, each one the
 * user changed marked so, with the agent's value it replaced; declined:
 * only that. Then the note. The agent acts on this text, so it lists the
 * values whole rather than only the edits.
 */
export function composeProposalReply(params: {
  fields: readonly ProposalField[];
  values: readonly ProposalValue[];
  accepted: boolean;
  note: string;
}): string {
  const { fields, values, accepted, note } = params;
  const typed = note.trim();
  if (!accepted) return ["Declined.", typed].filter(Boolean).join("\n\n");
  const lines = fields.map((field, index) => {
    const value = values[index] ?? field.value;
    const edited = !sameProposalValue(value, field.value);
    const label = edited ? `${field.label} (edited)` : field.label;
    const was = edited ? `\n  (was:${shownValue(field, field.value)})` : "";
    return `- ${label}:${shownValue(field, value)}${was}`;
  });
  return ["Accepted, with these values:", lines.join("\n"), typed].filter(Boolean).join("\n\n");
}

/** A value as the reply lists it, after its label: inline, or as an
 *  indented block when it runs over lines. */
function shownValue(field: ProposalField, value: ProposalValue): string {
  const text = formatProposalValue(field, value);
  if (!text.includes("\n")) return ` ${text}`;
  return `\n${text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n")}`;
}

/** Answering: what it records (the values sent, the decision, the note),
 *  the reply it sends, and what the card says was sent under its title
 *  (the decision, and the note). Accept, Decline and Enter in the reply draft all answer
 *  through this. */
export function answerProposal(
  data: ProposalData,
  state: ProposalState | null,
  accepted: boolean,
  note: string,
): AgentWidgetAnswer<ProposalState> {
  const values = proposalValues(data.fields, state);
  // The state keeps what its schema takes; the reply carries it whole.
  const typed = note.trim().slice(0, PROPOSAL_LIMITS.note);
  return {
    state: { values, decision: accepted ? "accepted" : "declined", ...(typed ? { note: typed } : {}) },
    reply: composeProposalReply({ fields: data.fields, values, accepted, note }),
    shown: `${accepted ? "Accepted" : "Declined"}${note.trim() ? ` — ${note.trim()}` : ""}`,
  };
}
