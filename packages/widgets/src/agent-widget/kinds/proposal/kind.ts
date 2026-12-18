/**
 * The proposal kind (MET-322), worker-safe: what the agent hands it, what
 * the user's answer records, and when the agent should place one. Its
 * face is ./face.tsx; it is put together as an editor widget in
 * ./index.ts.
 */
import { z } from "zod";
import { AGENT_WIDGET_NOTE_LIMIT, defineAgentWidgetKind, shorten } from "../../kind";

/** What fits a heading, a label and a chip; past these, the call fails and
 *  the agent is told to shorten it. */
export const PROPOSAL_LIMITS = {
  title: 80,
  summary: 200,
  action: 40,
  label: 40,
  value: 4000,
  chip: 60,
  fields: 12,
  tags: 20,
  steps: 10,
  note: AGENT_WIDGET_NOTE_LIMIT,
};

const text = (what: string, limit: number) =>
  z.string().trim().min(1).max(limit, shorten(what, limit));

/**
 * What a proposal field holds, each with the line the tool's description
 * gives the agent for it. The type decides the value's shape and the
 * control the user edits it with.
 */
const PROPOSAL_FIELD_TYPES = {
  text: "one line of plain text (a title, a name, an address) — the default",
  markdown: "longer text, markdown allowed (a description, a message body)",
  tags: "short labels (labels, recipients): `value` is an array of strings",
  number: 'a number: `value` is a number, `unit` optional ("pts", "days")',
  scale:
    "one step of an ordered scale (priority, effort, 1–5): `steps` lists " +
    "them low to high, `value` is one of them",
} as const;

export type ProposalFieldType = keyof typeof PROPOSAL_FIELD_TYPES;

const FIELD_TYPES = Object.keys(PROPOSAL_FIELD_TYPES) as [
  ProposalFieldType,
  ...ProposalFieldType[],
];

const ProposalValueSchema = z.union([
  z.string().max(PROPOSAL_LIMITS.value, shorten("a value", PROPOSAL_LIMITS.value)),
  z.number(),
  z.array(text("a tag", PROPOSAL_LIMITS.chip)).max(PROPOSAL_LIMITS.tags),
]);

/** A field's value, whatever its type. */
export type ProposalValue = z.infer<typeof ProposalValueSchema>;

/** One field of a proposal: what the agent filled in, as the user edits it. */
const ProposalFieldSchema = z
  .object({
    label: text("a label", PROPOSAL_LIMITS.label),
    type: z.enum(FIELD_TYPES).optional(),
    value: ProposalValueSchema,
    steps: z
      .array(text("a step", PROPOSAL_LIMITS.chip))
      .min(2)
      .max(PROPOSAL_LIMITS.steps)
      .optional(),
    unit: z.string().trim().min(1).max(20).optional(),
  })
  .superRefine((field, ctx) => {
    for (const problem of fieldProblems(field)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [problem.path], message: problem.message });
    }
  });

export type ProposalField = z.infer<typeof ProposalFieldSchema>;

/** The kind of value a field of `type` holds. */
function proposalValueShape(type: ProposalFieldType): "string" | "number" | "array" {
  if (type === "tags") return "array";
  if (type === "number") return "number";
  return "string";
}

function shapeOf(value: ProposalValue): "string" | "number" | "array" {
  if (Array.isArray(value)) return "array";
  return typeof value === "number" ? "number" : "string";
}

/** Whether `value` fits `field`: its type's shape, and a scale's steps. A
 *  user's edit goes through this too, so a file edited by hand into a value
 *  the control can't hold reads as the agent's value instead. */
export function proposalValueFits(field: ProposalField, value: ProposalValue): boolean {
  const type = field.type ?? "text";
  if (shapeOf(value) !== proposalValueShape(type)) return false;
  return type !== "scale" || (field.steps ?? []).includes(value as string);
}

function fieldProblems(field: ProposalField): { path: string; message: string }[] {
  const type = field.type ?? "text";
  const problems: { path: string; message: string }[] = [];
  if (shapeOf(field.value) !== proposalValueShape(type)) {
    problems.push({ path: "value", message: `a ${type} field's value is a ${proposalValueShape(type)}` });
  }
  if (type === "scale" && !field.steps) {
    problems.push({ path: "steps", message: "a scale field needs steps" });
  } else if (type === "scale" && !field.steps?.includes(field.value as string)) {
    problems.push({ path: "value", message: "a scale field's value is one of its steps" });
  } else if (type !== "scale" && field.steps) {
    problems.push({ path: "steps", message: "steps are only for a scale field" });
  }
  if (type !== "number" && field.unit) {
    problems.push({ path: "unit", message: "unit is only for a number field" });
  }
  return problems;
}

const ProposalDataSchema = z.object({
  title: text("a title", PROPOSAL_LIMITS.title),
  summary: text("a summary", PROPOSAL_LIMITS.summary).optional(),
  action: text("an action", PROPOSAL_LIMITS.action).optional(),
  fields: z.array(ProposalFieldSchema).min(1).max(PROPOSAL_LIMITS.fields),
});

export type ProposalData = z.infer<typeof ProposalDataSchema>;

/**
 * What the user did with a proposal. `values` are the field values as the
 * user left them, one per field, while it is open (their edits so far) and
 * once answered (what was sent); absent, the agent's values stand.
 */
const ProposalStateSchema = z.object({
  values: z.array(ProposalValueSchema).optional(),
  decision: z.enum(["accepted", "declined"]).optional(),
  // The note that went with the answer: shown nowhere now (the reply
  // carried it), kept as the file's record of what was answered.
  note: z.string().max(PROPOSAL_LIMITS.note).optional(),
});

export type ProposalState = z.infer<typeof ProposalStateSchema>;

export const proposalKind = defineAgentWidgetKind<ProposalData, ProposalState>({
  kind: "proposal",
  use:
    "before an action with effects outside this workspace (create a ticket, " +
    "send a message, book something), show what you will send, then end " +
    "your turn and act only when the session's next prompt accepts it, with " +
    "the values that prompt gives (the user may have edited them). `data`: " +
    "`title` (what accepting does and where, e.g. \"Create a Triage " +
    "ticket in MET\"), `action` (the accept button, e.g. \"Create ticket\"), " +
    "`summary` (optional, one line: only what the title and button don't " +
    "already say, such as who is notified or what can't be undone; leave it " +
    "out otherwise), and `fields`, each `{label, type, value}` where `type` is " +
    `${Object.entries(PROPOSAL_FIELD_TYPES)
      .map(([type, use]) => `"${type}" — ${use}`)
      .join("; ")}`,
  data: ProposalDataSchema,
  state: ProposalStateSchema,
  title: (data) => data.title,
});
