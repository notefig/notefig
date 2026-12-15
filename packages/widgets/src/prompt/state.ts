/**
 * Pure derivations for what the prompt blob shows — no React, no
 * collections. The state machine itself is ./machine.ts; these read the
 * round's transcript for the face, and keep the summary logic unit-testable
 * without mounting Tiptap.
 */
import {
  isChoiceKind,
  sortEntriesChronologically,
  WIDGET_RESPOND_TOOL_NAME,
  WidgetResponseSchema,
  type AgentEntry,
  type AgentTaskRow,
  type AgentTurn,
  type ProposalField,
  type ProposalValue,
  type ToolCallUpdate,
  type WidgetResponse,
  type WidgetResponseKind,
} from "@notefig/shared/agent";
import { basename } from "./basename";
import type { WidgetPromptTarget } from "./host";

export type BlobPhase =
  | "composing"
  | "sending"
  | "queued"
  | "running"
  | "needs-permission"
  | "needs-auth"
  | "needs-answer"
  | "done"
  | "error";

/** Whether the bound round's session is compacting for it: the compaction
 *  its prompt asked for, or one the harness ran during its turn. */
export function compactsRound(
  task: Pick<AgentTaskRow, "compaction"> | undefined,
  turnId: string | null | undefined,
): boolean {
  const compaction = task?.compaction;
  return !!turnId && compaction?.status === "compacting" && compaction.turnId === turnId;
}

/**
 * The transient status line while running: the latest tool call still in
 * flight, labeled by its title (adapters send human titles; MCP prefixes are
 * stripped upstream) with the primary file basename when one is known.
 */
export function deriveActiveToolLine(entries: AgentEntry[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type !== "tool_call" || !entry.toolCall) continue;
    const status = entry.toolCall.status ?? "pending";
    if (status !== "pending" && status !== "in_progress") continue;
    // Never return "" — an empty label would render as a blank line where
    // the caller's `||` fallback should kick in instead.
    const title = entry.toolCall.title?.trim();
    const path = entry.toolCall.locations?.[0]?.path;
    const file = path ? basename(path).trim() : "";
    if (title && file) return `${title} · ${file}`;
    if (title) return title;
    if (file) return file;
    return null;
  }
  return null;
}

/**
 * A one-line teaser of the latest assistant text while running, for the
 * running row's second line when no tool call is currently in flight (see
 * deriveActiveToolLine). Same hygiene: stop at the first match scanning
 * backward, never return "".
 */
export function deriveLatestAssistantLine(
  entries: AgentEntry[],
): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type !== "assistant") continue;
    const text = entry.text?.trim();
    return text ? text : null;
  }
  return null;
}

/**
 * The turn's widget response (MET-92), derived from the transcript rather
 * than stored anywhere: the `widget_respond` tool's `tool_call` entry IS the
 * record (its execute is validate-and-acknowledge; see widget-respond.ts),
 * the same transcript-as-record design `findBlobAuthorTask` uses for blob
 * routing. Backward scan = last-write-wins when the agent calls it twice.
 * Malformed or missing `rawInput` (an adapter that doesn't stream it) is
 * skipped, so the caller falls back to the plain done face — the same
 * degradation as a harness that never calls the tool at all.
 *
 * Matching on `title` is deliberate, not a typo for a name field: ACP's
 * ToolCallUpdate has NO tool-name field — the identity only travels in
 * `title`, which harnesses mint from the MCP tool name and the service
 * normalizes (normalizeMcpToolName strips the `mcp__notefig__`/
 * `metrists_` prefixes) so entries carry the plain name here. Same
 * contract findBlobAuthorTask matches against.
 */
export function deriveWidgetResponse(
  entries: AgentEntry[],
): WidgetResponse | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type !== "tool_call" || !entry.toolCall) continue;
    const response = readWidgetResponse(entry.toolCall);
    if (response) return response;
  }
  return null;
}

/** One call's response: a `widget_respond` call whose input parses and
 *  that the tool didn't refuse (it refuses on an unnamed session, and the
 *  agent calls again once it's named), else null. The single reading both
 *  the done face (above) and the chat's transcript card (./transcript.tsx)
 *  go through. */
export function readWidgetResponse(
  call: ToolCallUpdate,
): WidgetResponse | null {
  if (call.title !== WIDGET_RESPOND_TOOL_NAME || call.status === "failed") return null;
  const parsed = WidgetResponseSchema.safeParse(call.rawInput);
  return parsed.success ? parsed.data : null;
}

/**
 * The card chrome per phase. Done is the widget's resting face — it sits in
 * the document long-term, so it sheds the card shadow and softens to stay
 * out of the prose's way; every other phase keeps the raised look of an
 * active control, with amber/muted washes for the two attention states.
 * A done turn whose response flags an issue borrows the error face's
 * treatment — tinted border, tinted text — in warning amber rather than
 * destructive red. (The caller composes this with the invariant
 * "rounded-lg border".)
 */
/**
 * Whether the captured reference may be removed: exactly the phases where
 * the NEXT prompt is being composed — a fresh widget, a reply after a
 * settled round, or the answer to the agent's question. While a turn is queued/running the quote is part of
 * what the agent received — a record, not a setting.
 */
export function referenceRemovalArmed(phase: BlobPhase): boolean {
  return takesTyping(phase);
}

/** The draft takes typing in these phases. The machine's `fieldEditable`
 *  is the authority; this is its reading for a face with no widget behind
 *  it (the marketing demo, tests). */
export function takesTyping(phase: BlobPhase): boolean {
  return (
    phase === "composing" ||
    phase === "done" ||
    phase === "error" ||
    phase === "needs-answer"
  );
}

export function blobCardClass(phase: BlobPhase, hasIssue: boolean): string {
  if (phase === "done") {
    return hasIssue
      ? "border-warning/40 bg-card/80"
      : "border-border/60 bg-card/80";
  }
  const raised = "shadow-lg shadow-black/5 dark:shadow-black/40";
  if (phase === "needs-auth") {
    return `${raised} border-warning/40 bg-background bg-gradient-to-b from-warning/10 to-warning/10`;
  }
  if (phase === "needs-permission" || phase === "needs-answer") {
    return `${raised} border-border bg-background bg-gradient-to-b from-muted/40 to-muted/40`;
  }
  return `${raised} border-border bg-card`;
}

/**
 * The `promptFromWidget` target for a prompt sent from this widget: the
 * workspace-relative document path (a path outside the workspace passes
 * through untouched), the anchor position (node view's live pos, falling
 * back to end-of-doc when the view can't provide one), and the empty-doc
 * flag. Shared by the initial send and the reply path — the file-path
 * slicing lives here once, testable, instead of twice in the component.
 *
 * `toRelativePath` is passed in rather than imported: path spelling is a
 * platform fact (posix vs win32) the host owns, and taking it as an argument
 * keeps this function testable without one.
 */
export function widgetPromptTarget(params: {
  documentPath: string;
  workspacePath: string;
  pos: number | undefined;
  docContentSize: number;
  isDocEmpty: boolean;
  reference?: { text: string; from: number; to: number } | null;
  toRelativePath: (
    workspacePath: string,
    absolutePath: string,
  ) => string | undefined;
}): WidgetPromptTarget {
  const {
    documentPath,
    workspacePath,
    pos,
    docContentSize,
    isDocEmpty,
    reference,
    toRelativePath,
  } = params;
  const path = toRelativePath(workspacePath, documentPath) || documentPath;
  return {
    path,
    pos: pos ?? docContentSize,
    isDocEmpty,
    ...(reference ? { reference } : {}),
  };
}

/**
 * The done face's one-line summary + expandable body. Collapsed, the line
 * is the outcome itself: response title, else the response markdown, else
 * the turn's last assistant text, else the bare Done/Stopped label.
 * Expanded, the line shows only the heading (title or label) so it doesn't
 * echo the body rendered below it. `body` null means there is nothing to
 * expand. Labels arrive resolved (this module stays i18n-free).
 */
export function deriveDoneLine(params: {
  response: WidgetResponse | null;
  fallbackText: string | null;
  cancelled: boolean;
  expanded: boolean;
  labels: { done: string; stopped: string; issue: string };
}): { summary: string; body: string | null; kind: WidgetResponseKind } {
  const { response, fallbackText, cancelled, expanded, labels } = params;
  // A choice question is its own heading, whole: nothing to expand, and
  // the options sit under it.
  if (response && isChoiceKind(response.kind)) {
    return { summary: response.markdown, body: null, kind: response.kind };
  }
  // No response reads as a plain answer: the turn's own text, or the label.
  const kind = response?.kind ?? "answer";
  const body = response?.markdown ?? fallbackText;
  const doneLabel = cancelled ? labels.stopped : labels.done;
  const kindLabel = kind === "issue" ? labels.issue : doneLabel;
  const heading = response?.title ?? kindLabel;
  const summary = expanded ? heading : (response?.title ?? body ?? doneLabel);
  return { summary, body, kind };
}

/**
 * The prompt a choice answer sends: the picked options (one plainly, several
 * as a list), then whatever the user typed in the field as a note. With
 * nothing picked it is just the note — the field still takes a free answer.
 */
export function composeChoiceAnswer(picked: string[], note: string): string {
  const typed = note.trim();
  const choice =
    picked.length <= 1
      ? (picked[0] ?? "")
      : picked.map((option) => `- ${option}`).join("\n");
  return [choice, typed].filter(Boolean).join("\n\n");
}

/**
 * The prompt a proposal's answer sends. Accepted: every field as it now
 * stands, each one the user changed marked so, with the agent's value it
 * replaced; declined: only that. Then the typed note. The agent acts on
 * this text, so it lists the values whole rather than only the edits.
 */
export function composeProposalAnswer(params: {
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
  return ["Accepted, with these values:", lines.join("\n"), typed]
    .filter(Boolean)
    .join("\n\n");
}

/** A value as the answer lists it, after its label: inline, or as an
 *  indented block when it runs over lines. */
function shownValue(field: ProposalField, value: ProposalValue): string {
  const text = formatProposalValue(field, value);
  if (!text.includes("\n")) return ` ${text}`;
  return `\n${text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n")}`;
}

/** A value as text: tags comma-separated, a number with its unit. */
export function formatProposalValue(
  field: Pick<ProposalField, "unit">,
  value: ProposalValue,
): string {
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "number") {
    return field.unit ? `${value} ${field.unit}` : String(value);
  }
  return value;
}

export function sameProposalValue(a: ProposalValue, b: ProposalValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => item === b[index]);
  }
  return a === b;
}

/** The values a proposal's fields show: the user's edits for this round,
 *  else what the agent filled in. */
export function proposalValues(
  fields: readonly ProposalField[],
  edits: readonly ProposalValue[] | null,
): ProposalValue[] {
  return fields.map((field, index) => edits?.[index] ?? field.value);
}

/**
 * What a key does to a choice question's options. The caret stays in the
 * answer field; `focused` is the option the keys are on, null while they
 * are in the field. ↑/↓ walk one line — the options, then the field — so
 * ↑ from an empty field lands on the last option, ↑ past the first leaves
 * upward as caret movement does, and ↓ past the last is the field again.
 * They don't follow wrapped rows: that would mean measuring the chips.
 * ↓ from the block above enters at the other end, on the first option
 * (`ENTERED_FROM_ABOVE`, sent by the widget's keymap as the caret crosses
 * in). ←/→ step round the options, a digit or Space picks, Enter picks (or
 * sends a multiple choice's picks), Escape goes back to the field, and any
 * other key leaves to type. Null: not the options' key.
 */
export type ChoiceKey =
  | { focus: number | null; consumed: boolean }
  | { pick: number }
  | { send: true };

/** Not a key: the caret just came down into the widget from above. */
export const ENTERED_FROM_ABOVE = "EnteredFromAbove";

export function deriveChoiceKey(params: {
  key: string;
  focused: number | null;
  count: number;
  multiple: boolean;
  picked: number;
  draftEmpty: boolean;
}): ChoiceKey | null {
  const { key, focused, count } = params;
  if (focused === null) {
    if (key === ENTERED_FROM_ABOVE) return { focus: 0, consumed: true };
    return key === "ArrowUp" && params.draftEmpty
      ? { focus: count - 1, consumed: true }
      : null;
  }
  const digit = Number(key);
  if (Number.isInteger(digit) && digit >= 1 && digit <= count) {
    return { pick: digit - 1 };
  }
  if (key.startsWith("Arrow")) return arrowOverOptions(key, focused, count);
  switch (key) {
    case "Escape":
      return { focus: null, consumed: true };
    case " ":
      return { pick: focused };
    case "Enter":
      return params.multiple && params.picked > 0
        ? { send: true }
        : { pick: focused };
    default:
      return { focus: null, consumed: false };
  }
}

/** An arrow while the keys are on the options: ←/→ step round them, ↑/↓
 *  step along them and out of either end (see deriveChoiceKey). */
function arrowOverOptions(
  key: string,
  focused: number,
  count: number,
): ChoiceKey {
  switch (key) {
    case "ArrowLeft":
      return { focus: (focused - 1 + count) % count, consumed: true };
    case "ArrowRight":
      return { focus: (focused + 1) % count, consumed: true };
    case "ArrowUp":
      // Past the first, the key goes on: the caret leaves upward.
      return focused > 0
        ? { focus: focused - 1, consumed: true }
        : { focus: null, consumed: false };
    default:
      // ↓: past the last is the field.
      return { focus: focused < count - 1 ? focused + 1 : null, consumed: true };
  }
}

/** Kinds that mean "this call changed a document". */
const MUTATING_KINDS = new Set(["edit", "delete", "move"]);

export function isMutatingToolCall(call: ToolCallUpdate): boolean {
  if (call.kind && MUTATING_KINDS.has(call.kind)) return true;
  return (call.content ?? []).some((item) => item.type === "diff");
}

/** Collapse `.` and `..` segments, so a diff item's `./notes.md` names the
 *  same document as the absolute path everything else uses (the widget's
 *  own document path, the app's change attribution). */
function normalizeSlashPath(path: string): string {
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === ".") continue;
    if (segment === ".." && out.length > 1) out.pop();
    else if (segment !== "..") out.push(segment);
  }
  return out.join("/");
}

/**
 * Documents this turn touched, for the done-state chips. Locations carry
 * workspace-resolved absolute paths (the service synthesizes them from
 * rawInput.path when an adapter omits locations); diff content items are the
 * fallback, resolved against the workspace root when relative.
 */
export function deriveTouchedFiles(
  entries: AgentEntry[],
  workspacePath: string,
): string[] {
  const paths = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "tool_call" || !entry.toolCall) continue;
    if (!isMutatingToolCall(entry.toolCall)) continue;
    const locations = entry.toolCall.locations ?? [];
    for (const location of locations) paths.add(location.path);
    if (locations.length === 0) {
      for (const item of entry.toolCall.content ?? []) {
        if (item.type !== "diff") continue;
        paths.add(
          normalizeSlashPath(
            item.path.startsWith("/")
              ? item.path
              : `${workspacePath.replace(/\/$/, "")}/${item.path}`,
          ),
        );
      }
    }
  }
  return [...paths];
}

/**
 * The composer's keydown decision, pure so it's testable without mounting
 * the textarea. Enter (no Shift) always submits — send() itself no-ops on
 * an empty/sending draft, so this never needs to know draft state to decide
 * "send"; while a turn runs, sending queues, so Enter still wins over
 * `inFlight`. Escape with a turn in flight is "cancel": the caller stops
 * the agent (the chat tab also puts the prompt back, MET-94). Idle
 * Escape and "/" only special-case to "revert" (turn back into a literal
 * "/") when the draft is empty and the widget is summoned; a non-empty
 * draft on Escape falls back to "escape" (return focus to the doc, draft
 * kept). Backspace on an empty composer dismisses the widget entirely (no
 * literal "/" left behind) — gated by `canDismiss`, which is broader than
 * `canRevert`: reverting to a literal "/" only makes sense for a summoned
 * instance, but backspacing an empty widget away applies just as well to
 * one restored from a saved marker (`canDismiss` defaults to `canRevert`
 * for callers that predate the split).
 */
export type ComposerKeyAction =
  | { type: "send" }
  | { type: "cancel" }
  | { type: "revert" }
  | { type: "backspaceDismiss" }
  | { type: "escape" }
  | { type: "none" };

export function deriveComposerKeyAction(params: {
  key: string;
  shiftKey: boolean;
  draftEmpty: boolean;
  canRevert: boolean;
  canDismiss?: boolean;
  inFlight: boolean;
}): ComposerKeyAction {
  const { key, shiftKey, draftEmpty, canRevert, inFlight } = params;
  const canDismiss = params.canDismiss ?? canRevert;
  if (key === "Enter" && !shiftKey) return { type: "send" };
  if (key === "Escape") {
    if (inFlight) return { type: "cancel" };
    return draftEmpty && canRevert ? { type: "revert" } : { type: "escape" };
  }
  // The "//" path: a second "/" right after summoning means the user
  // wanted a literal slash.
  if (key === "/" && draftEmpty && canRevert) return { type: "revert" };
  if (key === "Backspace" && draftEmpty && canDismiss) {
    return { type: "backspaceDismiss" };
  }
  return { type: "none" };
}

export type ComposerButtonMode = "send" | "stop";

/**
 * The chat composer's single action button (MET-104): one slot that is Stop
 * while a turn runs and nothing is typed, and Send otherwise — the same Send
 * mid-turn, whether the harness takes the message into the running turn or
 * it waits for its own (MET-311). Stop is always actionable; Send needs a
 * non-empty draft and open inputs (the session/load window disables the
 * composer wholesale).
 */
export function deriveComposerButton(params: {
  isRunning: boolean;
  draftEmpty: boolean;
  inputsDisabled: boolean;
}): { mode: ComposerButtonMode; enabled: boolean } {
  const { isRunning, draftEmpty, inputsDisabled } = params;
  if (isRunning && draftEmpty) return { mode: "stop", enabled: true };
  return { mode: "send", enabled: !draftEmpty && !inputsDisabled };
}

/** How many queued turns run before mine (turn ids are ascending). */
export function deriveQueuePosition(
  taskTurns: AgentTurn[],
  myTurnId: string,
): number {
  return taskTurns.filter(
    (turn) => turn.status === "queued" && turn.turnId < myTurnId,
  ).length;
}

/**
 * What a widget's session is doing apart from the widget's own round
 * (MET-284), for the widget's quiet footer. Most pressing first: it needs
 * the user (a permission waits, or a sign-in), then it is working, then
 * prompts wait in its queue. The turn named is the one it is on, so the
 * footer can say where it came from. The widget's own turn is left out:
 * its face already says what that is doing.
 */
export type SessionActivity =
  | { kind: "idle" }
  | { kind: "queued"; count: number }
  | { kind: "working"; turnId: string }
  | { kind: "needs-you"; turnId: string | null };

export function deriveSessionActivity({
  task,
  taskTurns,
  pendingPermission,
  ownTurnId,
}: {
  task: Pick<AgentTaskRow, "authRequired"> | undefined;
  taskTurns: AgentTurn[];
  /** A permission request on the session waits for an answer. */
  pendingPermission: boolean;
  ownTurnId: string | null;
}): SessionActivity {
  if (!task) return IDLE;
  const own = taskTurns.find((turn) => turn.turnId === ownTurnId);
  if (task.authRequired) return signInActivity(taskTurns, own);
  const running = taskTurns.find((turn) => turn.status === "running");
  const queued = taskTurns.filter((turn) => turn.status === "queued");
  // First in line is the widget's own: its face says what it does, and
  // what queues behind it is the "newer" count.
  if ((running ?? firstById(queued)) === own && own) return IDLE;
  if (pendingPermission) return { kind: "needs-you", turnId: running?.turnId ?? null };
  if (running) return { kind: "working", turnId: running.turnId };
  const waiting = queued.filter((turn) => turn !== own).length;
  return waiting > 0 ? { kind: "queued", count: waiting } : IDLE;
}

function firstById(turns: AgentTurn[]): AgentTurn | undefined {
  return turns.reduce<AgentTurn | undefined>(
    (first, turn) => (!first || turn.turnId < first.turnId ? turn : first),
    undefined,
  );
}

const IDLE: SessionActivity = { kind: "idle" };

/**
 * A sign-in holds the session back. The prompt it interrupted failed on it
 * (its turn is the newest errored one) and runs again once the user signs
 * in; with none, the first queued prompt is what waits. A widget whose own
 * turn hasn't completed already asks for the sign-in on its face.
 */
function signInActivity(taskTurns: AgentTurn[], own: AgentTurn | undefined): SessionActivity {
  if (own && own.status !== "completed") return IDLE;
  const errored = taskTurns.filter((turn) => turn.status === "error");
  const newestError = errored.reduce<AgentTurn | undefined>(
    (newest, turn) => (!newest || turn.turnId > newest.turnId ? turn : newest),
    undefined,
  );
  const held = newestError ?? firstById(taskTurns.filter((turn) => turn.status === "queued"));
  return { kind: "needs-you", turnId: held?.turnId ?? null };
}

/** How many prompts the session was sent after the widget's own: zero
 *  when either side of the count is unknown (rows from before it). */
export function newerPromptCount(
  task: Pick<AgentTaskRow, "promptCount"> | undefined,
  ordinal: number | null,
): number {
  if (!task?.promptCount || !ordinal) return 0;
  return Math.max(0, task.promptCount - ordinal);
}

/**
 * What a settled round leaves behind, snapshotted when it settles: the
 * agent's widget_respond answer, the last assistant line (the summary when
 * there is no answer), the failure reason, and the documents it changed.
 * Stored with the round (the app's prompt-rounds collection), so the done
 * face reads the same thing whether the turn ended a second ago or before
 * a restart — the transcript it came from doesn't outlive the run.
 */
export type RoundOutcome = {
  response: WidgetResponse | null;
  summary: string | null;
  error: string | null;
  touchedFiles: string[];
};

export function deriveRoundOutcome({
  entries,
  error,
  workspacePath,
}: {
  /** The turn's transcript, in any order. */
  entries: AgentEntry[];
  error: string | undefined;
  workspacePath: string;
}): RoundOutcome {
  const sorted = sortEntriesChronologically(entries);
  return {
    response: deriveWidgetResponse(sorted),
    summary: deriveLatestAssistantLine(sorted),
    error: error ?? null,
    touchedFiles: deriveTouchedFiles(sorted, workspacePath),
  };
}
