import { z } from "zod";
import type { AgentTool } from "@notefig/agent";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  mintAgentWidgetId,
  serializeAgentWidget,
} from "@notefig/widgets/agent-widget/marker-codec";
import { agentWidgetAttrs, agentWidgetNodeName } from "@notefig/widgets/agent-widget/node";
import { AGENT_WIDGET_KINDS } from "@notefig/widgets/agent-widget/kinds/definitions";
import { resolveWorkspacePath } from "@/utils/fs";

export const PLACE_WIDGET_TOOL_NAME = "place_widget";

/** The kinds an agent can place: each kind's own editor widget's. */
const KINDS = new Map(AGENT_WIDGET_KINDS.map((kind) => [kind.kind, kind]));
const KIND_NAMES = [...KINDS.keys()] as [string, ...string[]];
const dataSchemas = [...KINDS.values()].map((kind) => kind.data as z.ZodTypeAny);

const InputSchema = z
  .object({
    path: z.string().min(1),
    kind: z.enum(KIND_NAMES),
    data: dataSchemas.length === 1
      ? dataSchemas[0]
      : z.union(dataSchemas as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]),
    after: z.string().optional(),
  })
  .superRefine((input, ctx) => {
    // The union above lets the data of any kind through; the kind named
    // decides which.
    const parsed = KINDS.get(input.kind)!.data.safeParse(input.data);
    if (parsed.success) return;
    for (const issue of parsed.error.issues) {
      ctx.addIssue({ ...issue, path: ["data", ...issue.path] });
    }
  });

type PlaceWidgetInput = z.infer<typeof InputSchema>;

/**
 * Put a widget into a document (MET-322): the one tool for every kind an
 * agent can place (each kind in AGENT_WIDGET_KINDS, whose `use`
 * lines its description lists, so a new kind reaches the agent with no
 * change here).
 *
 * The widget is its comment in the file (the widgets package's marker
 * codec), bound to the calling session: the user's acting on it comes back
 * to this session as a prompt opening with a line naming the widget. The
 * agent never writes the comment itself; the ids are minted here.
 *
 * Into a document open in an editor, the widget goes in as an edit of that
 * editor, which saves it: a file write would lose to the editor's own save
 * of anything typed meanwhile (the prompt that started this turn binds its
 * widget with one). Into a closed one, it is written as a harness write
 * is. Either way sync's claims are asked first.
 */
export const placeWidget: AgentTool<PlaceWidgetInput, { id: string; path: string }> = {
  name: PLACE_WIDGET_TOOL_NAME,
  title: "agentToolPlaceWidget",
  description:
    "Place a widget in a workspace markdown document, where the user sees it and can act on it. " +
    "`path` is the document; `after` is the exact text of a line in it to place the widget after " +
    "(the end of that paragraph or block), or leave it out to place it at the end. Pick its `kind`: " +
    [...KINDS.values()].map((kind) => `"${kind.kind}" — ${kind.use}`).join(". ") +
    ". When the user acts on it, this session gets a prompt that opens with " +
    "`[Widget <kind> <id> \"<title>\" in <path>]`, the id this call returns. Never write or edit " +
    "a widget's `<!-- notefig:widget … -->` comment in the file yourself.",
  input: InputSchema,
  async execute(ctx, input) {
    const resolved = resolveWorkspacePath(ctx.workspacePath, input.path);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const path = resolved.absolute;
    if (!/\.(md|markdown)$/i.test(path)) {
      return { ok: false, error: "a widget goes into a markdown document (.md)" };
    }
    const { documents, sync, editors } = ctx.services;
    const id = mintAgentWidgetId();
    const comment = serializeAgentWidget({
      kind: input.kind,
      id,
      taskId: ctx.taskId,
      data: input.data as Record<string, unknown>,
      state: null,
    });
    if (!comment) return { ok: false, error: "this session can't place widgets" };
    const placement: Placement = { path, comment, after: input.after };
    try {
      const editor = editors.markdownEditor(path);
      const placed =
        editor && !editor.isDestroyed
          ? await placeInEditor(editor, sync, placement)
          : await placeInFile(documents, sync, placement);
      if (placed === "missing") {
        return {
          ok: false,
          error:
            `no line of ${input.path} reads ${JSON.stringify(input.after)}: give the exact text ` +
            "of one of its lines as `after`, or leave `after` out to place it at the end",
        };
      }
      return placed ? { ok: false, error: placed } : { ok: true, value: { id, path: input.path } };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};

type Placement = { path: string; comment: string; after?: string };
type Services = Parameters<typeof placeWidget.execute>[0]["services"];
/** How placing went: null once placed, "missing" without the line, else
 *  why it was refused. */
type Placed = null | "missing" | string;

/** Into the open document, as an edit of its editor. */
async function placeInEditor(
  editor: Editor,
  sync: Services["sync"],
  { path, comment, after }: Placement,
): Promise<Placed> {
  if (insertionPos(editor.state.doc, after) === null) return "missing";
  const refusal = await sync.claimWrite(path, (current) => insertBlock(current, comment, after) ?? current);
  if (refusal) return refusal;
  // Where it goes in the document as it is now: the user may have typed
  // while the claim was out, which moves every position.
  if (editor.isDestroyed) return "the document closed while placing the widget; try again";
  const at = insertionPos(editor.state.doc, after);
  if (at === null) return "missing";
  insertIntoEditor(editor, at, comment);
  return null;
}

/** Into a document no editor has open, as a write of its file. */
async function placeInFile(
  documents: Services["documents"],
  sync: Services["sync"],
  { path, comment, after }: Placement,
): Promise<Placed> {
  if (documents.hasUnsavedEdits(path)) await documents.whenWritesSettled(path);
  const next = insertBlock(await documents.read(path), comment, after);
  if (next === null) return "missing";
  const refusal = await sync.claimWrite(path, () => next);
  if (refusal) return refusal;
  await documents.write(path, next, { source: "agent" });
  return null;
}

/** A line as its text reads in the editor: the markdown that marks it a
 *  heading, list item or quote, and inline emphasis, taken off. */
function lineText(line: string): string {
  return line
    .trim()
    .replace(/^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/[*_`~]/g, "")
    .trim();
}

/** Where in an editor's document the widget goes: after the top-level
 *  block one of whose lines reads `after`, or at the end. Null when no
 *  block has that line. */
export function insertionPos(doc: PMNode, after?: string): number | null {
  if (after === undefined || after.trim() === "") return doc.content.size;
  const wanted = lineText(after);
  let found: number | null = null;
  doc.forEach((block, offset) => {
    if (found !== null) return;
    const lines = block.textBetween(0, block.content.size, "\n", "\n").split("\n");
    if (lines.some((line) => lineText(line) === wanted)) found = offset + block.nodeSize;
  });
  return found;
}

function insertIntoEditor(editor: Editor, at: number, comment: string): void {
  const attrs = agentWidgetAttrs(comment.slice(4, -3));
  const type = editor.schema.nodes[agentWidgetNodeName(attrs.kind!)];
  // Filled: a kind's node holds the reply draft, empty to begin with.
  const node = type.createAndFill({ ...attrs, source: null });
  if (!node) return;
  // The agent's, not the user's: their undo never takes it out.
  editor.view.dispatch(editor.state.tr.insert(at, node).setMeta("addToHistory", false));
}

/**
 * `markdown` with `block` set on lines of its own: after the block holding
 * the first line that reads `after` (trimmed), or at the end. Null when no
 * line reads `after`. A blank line on each side keeps it a block of its own.
 */
export function insertBlock(markdown: string, block: string, after?: string): string | null {
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  let at = lines.length;
  if (after !== undefined && after.trim() !== "") {
    // Matched as the open editor matches it (insertionPos): the line's
    // text, its markdown marks taken off, so `after` finds the same line
    // whether or not the document is open.
    const wanted = lineText(after);
    const found = lines.findIndex((line) => lineText(line) === wanted);
    if (found < 0) return null;
    at = found + 1;
    // The rest of that block: up to the next blank line.
    while (at < lines.length && lines[at].trim() !== "") at += 1;
  }
  const before = lines.slice(0, at);
  const rest = lines.slice(at);
  while (before.length > 0 && before[before.length - 1].trim() === "") before.pop();
  while (rest.length > 0 && rest[0].trim() === "") rest.shift();
  const parts = [...before, ...(before.length > 0 ? [""] : []), ...block.split("\n")];
  if (rest.length > 0) parts.push("", ...rest);
  else parts.push("");
  return parts.join(newline);
}
