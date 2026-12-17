import { describe, expect, it } from "vitest";
import type { ProposalField } from "../kinds/proposal/kind";
import {
  answerProposal,
  composeProposalReply,
  formatProposalValue,
  proposalValues,
} from "../kinds/proposal/answer";

const FIELDS: ProposalField[] = [
  { label: "Title", value: "Agent proposals" },
  { label: "Priority", type: "scale", steps: ["Low", "High"], value: "Low" },
  { label: "Labels", type: "tags", value: ["Feature"] },
  { label: "Estimate", type: "number", value: 3, unit: "pts" },
  { label: "Body", type: "markdown", value: "One.\n\n- two" },
];
const agents = FIELDS.map((field) => field.value);

describe("proposal values", () => {
  it("are the user's where they fit the field, else the agent's", () => {
    const values = proposalValues(FIELDS, {
      values: ["Renamed", "Urgent", "not tags", 5, "Two."],
    });
    // "Urgent" isn't a step, and a string isn't tags: the agent's stand.
    expect(values).toEqual(["Renamed", "Low", ["Feature"], 5, "Two."]);
  });

  it("are the agent's with no state", () => {
    expect(proposalValues(FIELDS, null)).toEqual(agents);
    expect(proposalValues(FIELDS, { values: undefined })).toEqual(agents);
  });
});

describe("composeProposalReply", () => {
  it("accepted: every value, the edited ones marked with what they replaced, then the note", () => {
    const values = [...agents];
    values[1] = "High";
    values[2] = ["Feature", "Agents"];
    expect(composeProposalReply({ fields: FIELDS, values, accepted: true, note: " ship it " })).toBe(
      [
        "Accepted, with these values:",
        "",
        "- Title: Agent proposals",
        "- Priority (edited): High",
        "  (was: Low)",
        "- Labels (edited): Feature, Agents",
        "  (was: Feature)",
        "- Estimate: 3 pts",
        "- Body:",
        "    One.",
        "    ",
        "    - two",
        "",
        "ship it",
      ].join("\n"),
    );
  });

  it("declined: only that, and the note", () => {
    expect(composeProposalReply({ fields: FIELDS, values: agents, accepted: false, note: "" })).toBe("Declined.");
    expect(composeProposalReply({ fields: FIELDS, values: agents, accepted: false, note: "Not now" })).toBe(
      "Declined.\n\nNot now",
    );
  });

  it("formats tags and numbers as text", () => {
    expect(formatProposalValue({}, ["a", "b"])).toBe("a, b");
    expect(formatProposalValue({ unit: "days" }, 2)).toBe("2 days");
    expect(formatProposalValue({}, 2.5)).toBe("2.5");
  });
});

describe("answerProposal", () => {
  it("records the values sent, the decision and the note, and sends them with the note last", () => {
    const data = { title: "Ticket", fields: FIELDS };
    const answered = answerProposal(data, { values: ["Renamed", "High"] }, true, " soon ");
    expect(answered.state).toEqual({
      values: ["Renamed", "High", ["Feature"], 3, "One.\n\n- two"],
      decision: "accepted",
      note: "soon",
    });
    expect(answered.reply.startsWith("Accepted, with these values:")).toBe(true);
    expect(answered.reply.endsWith("\n\nsoon")).toBe(true);
    expect(answered.shown).toBe("Accepted — soon");
    const declined = answerProposal(data, null, false, "");
    expect(declined.state).toEqual({ values: agents, decision: "declined" });
    expect(declined.shown).toBe("Declined");
  });
});
