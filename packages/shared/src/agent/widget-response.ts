import { z } from "zod";

/**
 * What a proposal field holds, each with the line the tool's description
 * gives the agent for it. The type decides the value's shape and the
 * control the user edits it with.
 */
export const PROPOSAL_FIELD_TYPES = {
  text: "one line of plain text (a title, a name, an address) — the default",
  markdown:
    "longer text, markdown allowed (a description, a message body)",
  tags: "short labels (labels, recipients): `value` is an array of strings",
  number: "a number: `value` is a number, `unit` optional (\"pts\", \"days\")",
  scale:
    "one step of an ordered scale (priority, effort, 1–5): `steps` lists " +
    "them low to high, `value` is one of them",
} as const;

export type ProposalFieldType = keyof typeof PROPOSAL_FIELD_TYPES;

/**
 * What a `widget_respond` call can be, one entry per kind: when the agent
 * should reach for it (`use`, the line the tool's description advertises)
 * and whether the round then waits on the user (`awaitsReply`, which the
 * widget's state machine reads). A new kind of response — multiple-choice
 * options, an approval — is a new entry here plus the fields it carries in
 * the schema below; the tool's description and the widget follow. Blocks
 * an agent places on its own will draw on this same table (see the note in
 * @notefig/widgets' registry.ts).
 */
export const WIDGET_RESPONSE_KINDS = {
  answer: {
    use: "your response to the request — the default",
    awaitsReply: false,
  },
  issue: {
    use: "a blocker or problem you hit and couldn't resolve",
    awaitsReply: false,
  },
  single_choice: {
    use:
      "the request has readings that lead to different results, or a " +
      "decision shapes much of the work, and neither the widget context nor " +
      "the document settles it. Ask before doing the work it decides (do the " +
      "parts that don't depend on it), not after; don't ask what the document " +
      "answers or about a small edit the user can undo. Put the question in " +
      "`markdown` and concrete outcomes in `options`, the one you'd pick " +
      "first, no \"Other\" (the user can type their own). Never ask the user " +
      "in an answer's prose; their pick arrives as your next prompt",
    awaitsReply: true,
  },
  multiple_choice: {
    use:
      "like single_choice, when the `options` are independent additions the " +
      "user may want any number of, not alternatives",
    awaitsReply: true,
  },
  proposal: {
    use:
      "before an action with effects outside this workspace (creating a " +
      "ticket, sending a message, booking, publishing), show what you are " +
      "about to send as `fields` the user can edit, and stop: don't act yet. " +
      "`title` names it (\"New Linear ticket\"), `markdown` is one line on " +
      "what accepting does, `action` the button (\"Create ticket\"). Give " +
      "each field the `type` that fits its value: " +
      describeFieldTypes() +
      ". Their " +
      "reply arrives as your next prompt: act only if it says Accepted, with " +
      "the values it lists, which may differ from yours",
    awaitsReply: true,
  },
} as const satisfies Record<string, { use: string; awaitsReply: boolean }>;

export type WidgetResponseKind = keyof typeof WIDGET_RESPONSE_KINDS;

/** The kinds that carry `options` for the user to pick from. */
const CHOICE_KINDS: ReadonlySet<WidgetResponseKind> = new Set([
  "single_choice",
  "multiple_choice",
]);

export function isChoiceKind(kind: WidgetResponseKind): boolean {
  return CHOICE_KINDS.has(kind);
}

/** What fits a widget heading and a chip; past these, the call fails and
 *  the agent is told to shorten it. */
export const WIDGET_RESPONSE_LIMITS = {
  title: 80,
  question: 200,
  option: 60,
  label: 40,
  value: 4000,
  action: 40,
  fields: 12,
  tags: 20,
  steps: 10,
};


const FIELD_TYPES = Object.keys(PROPOSAL_FIELD_TYPES) as [
  ProposalFieldType,
  ...ProposalFieldType[],
];

const shortText = (what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(WIDGET_RESPONSE_LIMITS.option, shorten(what, WIDGET_RESPONSE_LIMITS.option));

/** One field of a proposal: what the agent filled in, as the user edits it. */
const ProposalFieldSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(WIDGET_RESPONSE_LIMITS.label, shorten("a label", WIDGET_RESPONSE_LIMITS.label)),
    type: z.enum(FIELD_TYPES).optional(),
    value: z.union([
      z
        .string()
        .max(WIDGET_RESPONSE_LIMITS.value, shorten("a value", WIDGET_RESPONSE_LIMITS.value)),
      z.number(),
      z.array(shortText("a tag")).max(WIDGET_RESPONSE_LIMITS.tags),
    ]),
    steps: z.array(shortText("a step")).min(2).max(WIDGET_RESPONSE_LIMITS.steps).optional(),
    unit: z.string().trim().min(1).max(20).optional(),
  })
  .superRefine((field, ctx) => {
    const type = field.type ?? "text";
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    const shape = Array.isArray(field.value) ? "array" : typeof field.value;
    const wants = { tags: "array", number: "number" } as Record<string, string>;
    const expected = wants[type] ?? "string";
    if (shape !== expected) {
      issue("value", `a ${type} field's value is a ${expected}`);
    }
    if (type === "scale") {
      if (!field.steps) issue("steps", "a scale field needs steps");
      else if (!field.steps.includes(field.value as string)) {
        issue("value", "a scale field's value is one of its steps");
      }
    } else if (field.steps) {
      issue("steps", "steps are only for a scale field");
    }
    if (type !== "number" && field.unit) {
      issue("unit", "unit is only for a number field");
    }
  });

export type ProposalField = z.infer<typeof ProposalFieldSchema>;

/** A field's value, whatever its type. */
export type ProposalValue = ProposalField["value"];

/**
 * A list sent as its JSON text, read as the list. Some harnesses (OpenCode)
 * deliver a nested argument stringified; the MCP server repairs the call,
 * but the transcript keeps the raw input the widget reads back, so the
 * schema itself takes either form and both readers agree.
 */
function parsedIfString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

const KINDS = Object.keys(WIDGET_RESPONSE_KINDS) as [
  WidgetResponseKind,
  ...WidgetResponseKind[],
];

/**
 * The `widget_respond` payload — the agent's final answer to an in-document
 * prompt widget (MET-92).
 *
 * It lives in shared because two packages read it and neither owns the
 * other: the tool that declares it (`agent/tools/widget-respond.ts` in the
 * desktop app) and the widget that derives its done face from the
 * transcript entry's `rawInput` (`deriveWidgetResponse` in
 * @notefig/widgets). One definition is what keeps the writer and the reader
 * from drifting.
 *
 * One flat object whatever the kind, not a union per kind: a tool's input
 * schema must be an object at the top level (the Anthropic API refuses a
 * top-level anyOf), so a field only one kind carries (options, say) goes
 * here as optional and is checked against the kind with a refinement
 * (`options`: required by the choice kinds, refused by the rest). The one
 * nested value, a proposal's `fields`, is read from its JSON text too
 * (`parsedIfString`): harness-side argument mangling (the OpenCode
 * stringified-payload quirk mcp-server.ts repairs) reaches the transcript
 * the widget reads unrepaired.
 */
export const WidgetResponseSchema = z
  .object({
    kind: z.enum(KINDS),
    markdown: z
      .string()
      .min(1),
    // The widget's one heading: required of every kind but the choices,
    // whose question is the heading (see the refinement below). Optional
    // in the type, since answers saved before it was required have none.
    title: z
      .string()
      .trim()
      .max(WIDGET_RESPONSE_LIMITS.title, shorten("a title", WIDGET_RESPONSE_LIMITS.title))
      .optional(),
    options: z
      .array(
        z
          .string()
          .min(1)
          .max(WIDGET_RESPONSE_LIMITS.option, shorten("an option", WIDGET_RESPONSE_LIMITS.option)),
      )
      .min(2)
      .max(8)
      .optional(),
    // A proposal's fields, in the order the user reads them.
    fields: z
      .preprocess(
        parsedIfString,
        z.array(ProposalFieldSchema).min(1).max(WIDGET_RESPONSE_LIMITS.fields),
      )
      .optional(),
    // A proposal's accept button: what accepting does, in a word or two.
    action: z
      .string()
      .trim()
      .min(1)
      .max(WIDGET_RESPONSE_LIMITS.action, shorten("an action", WIDGET_RESPONSE_LIMITS.action))
      .optional(),
  })
  .superRefine((response, ctx) => {
    const choice = isChoiceKind(response.kind);
    // A choice's `markdown` is the question itself, read as the heading.
    if (choice && response.markdown.length > WIDGET_RESPONSE_LIMITS.question) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["markdown"],
        message: shorten("a question", WIDGET_RESPONSE_LIMITS.question),
      });
    }
    if (choice && !response.options) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["options"],
        message: `${response.kind} needs options`,
      });
    }
    if (!choice && response.options) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["options"],
        message: "options are only for single_choice and multiple_choice",
      });
    }
    const proposal = response.kind === "proposal";
    if (proposal && !response.fields) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fields"],
        message: "proposal needs fields",
      });
    }
    for (const key of ["fields", "action"] as const) {
      if (!proposal && response[key] !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} is only for proposal`,
        });
      }
    }
  });

/**
 * What the agent must send: a response with its title, the widget's one
 * heading, on every kind but the choices (their question is the heading).
 * Readers take `WidgetResponseSchema` instead, so a response recorded
 * before the title was required still reads.
 */
export const WidgetRespondInputSchema = WidgetResponseSchema.superRefine((response, ctx) => {
  if (!isChoiceKind(response.kind) && !response.title) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["title"],
      message:
        "a title is required: a few words naming this response, which the " +
        "widget shows as its heading",
    });
  }
});

function describeFieldTypes(): string {
  return Object.entries(PROPOSAL_FIELD_TYPES)
    .map(([type, use]) => `"${type}" — ${use}`)
    .join("; ");
}

function shorten(what: string, limit: number): string {
  return `${what} is at most ${limit} characters — shorten it and call again`;
}

export type WidgetResponse = z.infer<typeof WidgetResponseSchema>;

/** The round this response ends waits on the user's reply. */
export function awaitsReply(response: WidgetResponse | null): boolean {
  return response !== null && WIDGET_RESPONSE_KINDS[response.kind].awaitsReply;
}

/**
 * The tool's name as it reaches the widget. ACP's ToolCallUpdate has no
 * tool-name field — identity travels in `title`, which harnesses mint from
 * the MCP tool name and the service normalizes (normalizeMcpToolName strips
 * the `mcp__notefig__` / `metrists_` prefixes) — so transcript entries carry
 * this plain string. Shared so the widget can match on it without importing
 * the tool.
 */
export const WIDGET_RESPOND_TOOL_NAME = "widget_respond";
