import { z } from "zod";

/**
 * The widgets an agent places in a document (MET-322), one entry per kind.
 *
 * A placed widget is a block of the user's file, kept there as one comment
 * (`<!-- notefig:widget kind="…" id="…" task="…"` + its JSON + `-->`), and
 * bound to the session that placed it: acting on it (accepting a proposal)
 * sends that session a prompt. An agent places one with the app's one
 * placing tool, whatever the kind; a new kind is a new entry here plus its
 * face in @notefig/widgets (agent-widget/kinds), never a new tool.
 *
 * Each entry says when the agent should reach for the kind (`use`, which the
 * tool's description lists), what the agent hands it (`data`), and what the
 * user's acting on it records (`state`, written into the same comment, so
 * an answered widget shows as answered wherever the file is opened). Both
 * schemas live here, beside each other, because the tool validates `data`
 * and the widget reads both from the file.
 */
export interface AgentWidgetKind<Data = unknown, State = unknown> {
  use: string;
  data: z.ZodType<Data, z.ZodTypeDef, unknown>;
  state: z.ZodType<State, z.ZodTypeDef, unknown>;
  /** The few words naming one instance: its heading, and how a reply to
   *  the session refers to it. */
  title(data: Data): string;
}

/** What fits a heading, a label and a chip; past these, the call fails and
 *  the agent is told to shorten it. */
export const AGENT_WIDGET_LIMITS = {
  title: 80,
  summary: 200,
  action: 40,
  label: 40,
  value: 4000,
  chip: 60,
  fields: 12,
  tags: 20,
  steps: 10,
  note: 2000,
};

function shorten(what: string, limit: number): string {
  return `${what} is at most ${limit} characters — shorten it and call again`;
}

const text = (what: string, limit: number) =>
  z.string().trim().min(1).max(limit, shorten(what, limit));

/**
 * What a proposal field holds, each with the line the tool's description
 * gives the agent for it. The type decides the value's shape and the
 * control the user edits it with.
 */
export const PROPOSAL_FIELD_TYPES = {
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
  z.string().max(AGENT_WIDGET_LIMITS.value, shorten("a value", AGENT_WIDGET_LIMITS.value)),
  z.number(),
  z.array(text("a tag", AGENT_WIDGET_LIMITS.chip)).max(AGENT_WIDGET_LIMITS.tags),
]);

/** A field's value, whatever its type. */
export type ProposalValue = z.infer<typeof ProposalValueSchema>;

/** One field of a proposal: what the agent filled in, as the user edits it. */
const ProposalFieldSchema = z
  .object({
    label: text("a label", AGENT_WIDGET_LIMITS.label),
    type: z.enum(FIELD_TYPES).optional(),
    value: ProposalValueSchema,
    steps: z
      .array(text("a step", AGENT_WIDGET_LIMITS.chip))
      .min(2)
      .max(AGENT_WIDGET_LIMITS.steps)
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
export function proposalValueShape(type: ProposalFieldType): "string" | "number" | "array" {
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
  title: text("a title", AGENT_WIDGET_LIMITS.title),
  summary: text("a summary", AGENT_WIDGET_LIMITS.summary).optional(),
  action: text("an action", AGENT_WIDGET_LIMITS.action).optional(),
  fields: z.array(ProposalFieldSchema).min(1).max(AGENT_WIDGET_LIMITS.fields),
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
  note: z.string().max(AGENT_WIDGET_LIMITS.note).optional(),
});

export type ProposalState = z.infer<typeof ProposalStateSchema>;

const proposal: AgentWidgetKind<ProposalData, ProposalState> = {
  use:
    "before an action with effects outside this workspace (create a ticket, " +
    "send a message, book something), show what you will send, then end " +
    "your turn and act only when the session's next prompt accepts it, with " +
    "the values that prompt gives (the user may have edited them). `data`: " +
    "`title` (what it is, e.g. \"New Linear ticket\"), `summary` (one line: " +
    "what accepting does), `action` (the accept button, e.g. \"Create " +
    "ticket\"), and `fields`, each `{label, type, value}` where `type` is " +
    `${Object.entries(PROPOSAL_FIELD_TYPES)
      .map(([type, use]) => `"${type}" — ${use}`)
      .join("; ")}`,
  data: ProposalDataSchema,
  state: ProposalStateSchema,
  title: (data) => data.title,
};

export const AGENT_WIDGET_KINDS = { proposal };

export type AgentWidgetKindName = keyof typeof AGENT_WIDGET_KINDS;

export const AGENT_WIDGET_KIND_NAMES = Object.keys(AGENT_WIDGET_KINDS) as [
  AgentWidgetKindName,
  ...AgentWidgetKindName[],
];

/** The entry for `kind`, or null for a kind this build doesn't know (a
 *  file written by a newer app). */
export function agentWidgetKind(kind: string): AgentWidgetKind | null {
  return Object.prototype.hasOwnProperty.call(AGENT_WIDGET_KINDS, kind)
    ? (AGENT_WIDGET_KINDS[kind as AgentWidgetKindName] as AgentWidgetKind)
    : null;
}
