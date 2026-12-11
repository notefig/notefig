/**
 * The shape of a task's live agent state: the task row, its turns, its
 * transcript entries, and pending permission requests.
 *
 * These live in shared rather than beside the TanStack collections that
 * store them because they are read across a package boundary: @notefig/widgets
 * derives the prompt widget's whole state machine from turns and entries, and
 * neither package owns the other. The collections in the desktop app remain
 * the only place these rows are written.
 */
import type {
  AuthMethod,
  AvailableCommand,
  SessionConfigSelect,
  ToolCallUpdate,
} from "./acp-types";
import type { SessionUsage, TurnUsage } from "./usage";

export type AgentTaskStatus =
  | "starting"
  | "idle"
  | "running"
  | "cancelled"
  | "error"
  /** Persisted session restored after a restart — live but unspawned; first
   *  interaction revives it via ACP session/load (agent-persistence.ts). */
  | "restored"
  /** Revival failed (harness-side session gone) — read-only, deletable. */
  | "unavailable";

export type AgentTaskRow = {
  /** task_ (descending id: newest-first lexicographic sort) */
  taskId: string;
  /** Set when this task was spawned by another task (subagent pattern) */
  parentTaskId?: string;
  workspacePath: string;
  /** Short user-facing label: the first prompt, cut short, until the
   *  agent names the session (`session_rename`). */
  title: string;
  /**
   * Who named the session. Absent until the agent renames it: the title is
   * the placeholder or the first prompt. "agent" is final — the agent names
   * a session once, and a named session can't be renamed again.
   */
  titleSource?: "agent";
  /**
   * The session's color (`session-color.ts`), 0 through 11: picked when the
   * row is made and kept, so its widgets and its edits always read the
   * same. Absent on rows from before session colors: those show in the
   * neutral color.
   */
  colorSlot?: number;
  /**
   * The session's shape, 0 through 23, picked and kept like its color: the
   * two together are the session's mark. Absent on rows from before
   * session shapes: those show a plain tile.
   */
  shapeSlot?: number;
  /**
   * How many prompts the session has been sent, from a widget or the chat
   * (MET-284). Each turn carries its place in that count (`ordinal`), so a
   * widget can say how many prompts came after its own. Absent until the
   * first prompt, and on rows from before it was kept.
   */
  promptCount?: number;
  status: AgentTaskStatus;
  harnessId: string;
  /**
   * ACP session id, set once session/new (or session/load) succeeds. Rides
   * the row (not a KV side-key) so persistence and revival read one record.
   */
  sessionId?: string;
  createdAt: number;
  /**
   * Last-activity timestamp: bumped on insert, every status transition, and
   * prompt enqueue (queueing onto a busy task doesn't change status). Drives
   * session-list ordering; deliberately NOT bumped per streamed chunk.
   */
  updatedAt: number;
  /**
   * The last turn that ended on its own — completed or errored, never
   * cancelled by the user. Turn rows are ephemeral; this is what lets
   * "something happened here since you looked" survive a relaunch. Read
   * against the seen timestamps by `entities/attention.ts`.
   */
  lastSettled?: AgentTaskLastSettled;
  /**
   * "How to sign in" hint from the adapter/harness, surfaced on auth errors.
   * On the row (not just the AgentTask instance) so the banner flows through
   * useLiveQuery and can't lag behind an unrelated collection write.
   */
  authHint?: string;
  /**
   * Auth-blocked state is task-row state, not a collection of its own
   * (Stage 4 design). True from a prompt failing with "authentication
   * required" until a turn reaches the model again; `authMethods` carries
   * what `initialize` advertised so the panel can render sign-in affordances
   * straight off the row.
   */
  authRequired?: boolean;
  authMethods?: AuthMethod[];
  /**
   * The session's switchable settings (mode, model, …) as the agent last
   * reported them — MET-81. Runtime-only like `authMethods`: dropped by
   * `bootAgentTaskRow`, repopulated when session/new or session/load
   * answers, and kept current by the agent's config/mode notifications.
   * Absent or empty = the harness advertises nothing (picker hidden).
   */
  configOptions?: SessionConfigSelect[];
  /**
   * The slash commands and skills the session offers, as the agent last
   * reported them (`available_commands_update` — Claude sends it right
   * after session/new, before any turn). Runtime-only like
   * `configOptions`. Absent = not reported.
   */
  commands?: AvailableCommand[];
  /**
   * What the session has spent, summed over its settled turns, plus the
   * latest context fill. Durable: it rides the persisted row, so a restored
   * chat keeps its totals and deleting the task deletes them.
   */
  usage?: SessionUsage;
  /**
   * The session's context compaction, while there is one to tell: absent
   * when nothing is compacting. Runtime-only like `commands`: dropped by
   * `bootAgentTaskRow`, since a relaunch ends whatever was compacting.
   */
  compaction?: AgentTaskCompaction;
  /**
   * The session grants its permission requests without asking: told so by
   * a prompt (`@permissions:auto`), until one says otherwise. Absent, its
   * requests ask.
   */
  autoApprove?: true;
};

/**
 * Where a session's context compaction stands. `turnId` is the turn it
 * belongs to: the one that asked for it (a `compact` command), or the one
 * the harness compacted during on its own. A failure stays until the next
 * prompt is sent, so the user hears why nothing was freed.
 */
export type AgentTaskCompaction =
  | { status: "compacting"; turnId?: string }
  | { status: "failed"; turnId?: string; error?: string };

export type AgentTurnStatus =
  "queued" | "running" | "completed" | "cancelled" | "error";

export type AgentTaskLastSettled = {
  turnId: string;
  at: number;
  status: Extract<AgentTurnStatus, "completed" | "error">;
};

export type AgentTurn = {
  /** trn_ (ascending) — one per session/prompt round-trip */
  turnId: string;
  taskId: string;
  /** Empty while the turn is queued on a task whose session isn't up yet. */
  sessionId: string;
  status: AgentTurnStatus;
  /** ACP stop reason once the turn ends */
  stopReason?: string;
  /** Failure reason when status is "error" — the "why did it fail?" answer. */
  error?: string;
  startedAt: number;
  /** When it completed, failed or was cancelled (the `agent:turn-settled`
   *  moment). Absent while it runs and on replayed turns. */
  settledAt?: number;
  /**
   * The turn's place among its task's prompts, 1-based: the task's
   * `promptCount` when this prompt was sent. Absent on replayed turns.
   */
  ordinal?: number;
  /**
   * What this turn spent. Absent until the turn settles and on session/load
   * replay (ACP replays carry no usage); null when the harness reported
   * none. Turns are ephemeral, so per-turn usage is gone after a relaunch —
   * the session total on the task row is what lasts.
   */
  usage?: TurnUsage | null;
};

export type AgentEntryType =
  | "user"
  | "assistant"
  /** Coalesced agent_thought_chunk run (OpenCode streams these per token). */
  | "thought"
  | "tool_call"
  | "plan"
  /** A compaction finished here: the agent holds what came before only as
   *  its summary (`text`). Live only, like every entry; never replayed. */
  | "compaction"
  | "unknown";

/**
 * One item in a task's transcript — a flat, ordered stream. Text and tool
 * calls are peers (tools are NOT nested under a message), so a
 * text → tool → text sequence renders in the order it happened. Assistant
 * text is coalesced into a contiguous run; a new run starts after each tool
 * call. Ids are minted ascending (newEventId) so lexicographic sort =
 * chronological render order.
 */
export type AgentEntry = {
  /** evt_ (ascending: lexicographic sort = chronological) */
  id: string;
  taskId: string;
  turnId: string;
  type: AgentEntryType;
  /** user / assistant / thought text runs; compaction: its summary, if
   *  the harness sent one; unknown: the update's sessionUpdate kind */
  text?: string;
  /** tool_call: the ACP toolCallId this row coalesces */
  toolCallId?: string;
  /** tool_call: the coalesced tool call (title, kind, status, content, …) */
  toolCall?: ToolCallUpdate;
  /** plan: raw plan update payload */
  plan?: unknown;
  /** unknown: the full unrecognized session-update payload, kept verbatim
   * (D4) so a later stage can render it (e.g. agent_thought_chunk) for free */
  raw?: unknown;
  /**
   * Wall-clock insert time — absent on session/load replay (MET-94): ACP
   * carries no timestamps, so a replayed entry's true time is unknowable
   * and a revival-time stamp would lie. NEVER use this for ordering — ids
   * are the chronological order, present or not.
   */
  createdAt?: number;
};

export type AgentPermissionRequestRow = {
  id: string;
  taskId: string;
  sessionId: string;
  title: string;
  /** ACP PermissionOption[] rendered verbatim */
  options: unknown[];
  status: "pending" | "granted" | "denied" | "cancelled";
  /** When the harness asked: the ask's moment, for what arrived since. */
  requestedAt: number;
  /** The app's own consent gate (a tool that `requiresPermission`): always
   *  the user's to answer, never granted by `@permissions:auto`. */
  consent?: true;
};

/**
 * A turn's transcript in render order.
 *
 * Entry ids are minted ascending (see AgentEntry), so lexicographic sort IS
 * chronological order — `createdAt` is absent on session/load replay and must
 * never be used for this. The rule lives here, beside the type that
 * establishes it, because both the chat transcript and the prompt widget
 * depend on it and neither owns the other.
 */
export function sortEntriesChronologically(
  entries: AgentEntry[],
): AgentEntry[] {
  return [...entries].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** One row of a session's transcript: an entry, or a failed turn's error. */
export type TranscriptRow =
  | {
      kind: "entry";
      entry: AgentEntry;
      /** A prompt still waiting its turn. */
      queued: boolean;
      /** On a turn's prompt: what the turn spent, once it settled. */
      usage?: TurnUsage | null;
    }
  | { kind: "error"; turn: AgentTurn };

/**
 * A session's transcript as it reads: its entries in order, and each failed
 * turn's error right after that turn's last entry — where it happened, so
 * the turns after it read below it. An error whose turn has no entries left
 * (a replay dropped them) goes last.
 */
export function transcriptRows(
  entries: AgentEntry[],
  turns: AgentTurn[],
): TranscriptRow[] {
  const byId = new Map(turns.map((turn) => [turn.turnId, turn]));
  const rows: TranscriptRow[] = sortEntriesChronologically(entries).map((entry) => {
    const turn = entry.type === "user" ? byId.get(entry.turnId) : undefined;
    return {
      kind: "entry",
      entry,
      queued: turn?.status === "queued",
      usage: turn?.usage,
    };
  });
  const failed = turns.filter((turn) => turn.status === "error" && turn.error);
  if (failed.length === 0) return rows;

  const lastOfTurn = new Map<string, number>();
  rows.forEach((row, index) => {
    if (row.kind === "entry") lastOfTurn.set(row.entry.turnId, index);
  });
  const after = new Map<number, AgentTurn[]>();
  const orphans: AgentTurn[] = [];
  for (const turn of failed) {
    const index = lastOfTurn.get(turn.turnId);
    if (index === undefined) orphans.push(turn);
    else after.set(index, [...(after.get(index) ?? []), turn]);
  }
  const error = (turn: AgentTurn): TranscriptRow => ({ kind: "error", turn });
  return [
    ...rows.flatMap((row, index) => [row, ...(after.get(index) ?? []).map(error)]),
    ...orphans.map(error),
  ];
}
