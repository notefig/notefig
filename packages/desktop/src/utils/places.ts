/**
 * Places — the Everything view's list: the documents and sessions the user
 * works in, each with what happened in it, rather than every prompt as a
 * row of its own.
 *
 * A pure join over what other modules already keep: recent documents,
 * prompt rounds, sessions, running turns and the attention items
 * (utils/attention.ts). Nothing here is stored; a place exists because one
 * of those rows does.
 *
 * A document's prompts hang under it as a short thread. A session shows
 * its own last turn. What needs the user, what is running and what is new
 * happen inside their place — its thread line becomes the ask, the step or
 * the reply — and a place that needs the user rises to the top.
 *
 * A session is as recent as its last turn or the last time its chat was in
 * front of the user (the seen ledger, modules/seen), whichever is later:
 * opening one brings it up, as opening a document does.
 *
 * A widget's session is not a place of its own — its turns are its
 * document's thread, and so is a permission it asks for while one of them
 * runs — until the user opens it as a chat.
 */
import type {
  AgentPermissionRequestRow,
  AgentTaskMeta,
  AgentTaskRow,
} from "@/modules/agents/react";
import { isLiveRound, isShownRound, type PromptRound } from "@/modules/prompt-rounds";
import type { RecentDocument } from "@/modules/recent-documents";
import { seenKey } from "@/modules/seen";
import { attentionReason, type AttentionItem } from "@/utils/attention";

/** The newest prompts a document's thread shows, besides any still
 *  running or waiting. */
const THREAD_ROUNDS = 2;

/** What a thread line says first, as its glyph. */
export type PlaceLineGlyph =
  | "running"
  | "done"
  | "failed"
  | "new"
  | "said"
  | "approval"
  | "question"
  | "sign-in";

export interface PlaceLine {
  key: string;
  glyph: PlaceLineGlyph;
  /** What the line says, when the rows say it; otherwise the view reads it
   *  from the transcript (`turn`) or the item. */
  text?: string;
  /** The turn the line is about: its step while running, its last words
   *  once settled. */
  turn?: { taskId: string; turnId: string };
  /** What needs the user or is new on this line. */
  item?: AttentionItem;
  /** An approval's request, answered on the line. */
  permission?: AgentPermissionRequestRow;
}

/** How a place stands, most pressing first. */
export type PlaceState = "needs-you" | "live" | "new" | "quiet";

interface PlaceBase {
  key: string;
  workspacePath: string;
  /** The newest thing that happened in it: opened, prompted, answered. */
  at: number;
  state: PlaceState;
  lines: PlaceLine[];
  /** Since when it has needed the user (state "needs-you"). */
  waitingSince?: number;
  /** Since when its turn has been running (state "live"). */
  runningSince?: number;
}

export type Place = PlaceBase &
  (
    | { kind: "document"; path: string; isScratchpad: boolean }
    | { kind: "session"; meta: AgentTaskMeta }
  );

export interface Places {
  /** Today's places — and whatever needs the user or is moving, whenever
   *  it started — those first, then newest first. */
  today: Place[];
  earlier: Place[];
  /** Lines waiting on the user: asks and failures. */
  waiting: number;
  running: number;
}

/** The lines an attention item makes: the ask, the failure or the news. */
function itemLine(item: AttentionItem, key: string): PlaceLine {
  const turn = item.turnId
    ? { taskId: item.taskId, turnId: item.turnId }
    : undefined;
  switch (attentionReason(item)) {
    case "approval":
      return {
        key,
        glyph: "approval",
        text: item.permission?.title,
        item,
        permission: item.permission,
      };
    case "sign-in":
      return { key, glyph: "sign-in", item };
    case "question":
      return { key, glyph: "question", text: item.question, item };
    // What a result says is read off the item (`itemOutcome`): its files
    // changed, then its words.
    case "failed":
    case "unavailable":
      return { key, glyph: "failed", turn, item };
    case "finished":
      return { key, glyph: "new", turn, item };
  }
}

const NEEDS_YOU: ReadonlySet<PlaceLineGlyph> = new Set([
  "approval",
  "question",
  "sign-in",
  "failed",
]);

function needsYou(line: PlaceLine): boolean {
  // A failure needs the user when it is news; one already seen is history.
  return NEEDS_YOU.has(line.glyph) && line.item !== undefined;
}

function stateOf(lines: PlaceLine[]): PlaceState {
  if (lines.some(needsYou)) return "needs-you";
  if (lines.some((line) => line.glyph === "running")) return "live";
  if (lines.some((line) => line.glyph === "new")) return "new";
  return "quiet";
}

/** A prompt in a document's thread: what needs the user on it, else how it
 *  stands. */
function roundLine(
  round: PromptRound,
  item: AttentionItem | undefined,
): PlaceLine {
  const key = `round:${round.turnId}`;
  const turn = { taskId: round.taskId, turnId: round.turnId };
  if (item) return { ...itemLine(item, key), turn };
  if (isLiveRound(round)) {
    return { key, glyph: "running", text: round.prompt, turn };
  }
  return {
    key,
    glyph: round.status === "error" ? "failed" : "done",
    text: round.prompt,
    turn,
  };
}

/** A session's one line: what needs the user, else its running turn, else
 *  its last turn's last words. */
function sessionLine(
  task: AgentTaskRow,
  item: AttentionItem | undefined,
  runningTurnId: string | undefined,
): PlaceLine | null {
  const key = `session:${task.taskId}`;
  if (item) return itemLine(item, key);
  if (runningTurnId) {
    return {
      key,
      glyph: "running",
      turn: { taskId: task.taskId, turnId: runningTurnId },
    };
  }
  if (!task.lastSettled) return null;
  return {
    key,
    glyph: "said",
    turn: { taskId: task.taskId, turnId: task.lastSettled.turnId },
  };
}

function withState<P extends Omit<PlaceBase, "state">>(
  place: P,
): P & { state: PlaceState } {
  const state = stateOf(place.lines);
  return { ...place, state };
}

/** The oldest waiting line's moment: how long the place has waited. */
function waitingSince(lines: PlaceLine[]): number | undefined {
  const since = lines.filter(needsYou).map((line) => line.item!.since);
  return since.length > 0 ? Math.min(...since) : undefined;
}

const RANK: Record<PlaceState, number> = {
  "needs-you": 0,
  live: 1,
  new: 1,
  quiet: 2,
};

type PlaceRows = {
  documents: RecentDocument[];
  rounds: PromptRound[];
  sessions: AgentTaskMeta[];
  /** The turn each running session is on. */
  runningTurns: { taskId: string; turnId: string; startedAt: number }[];
  items: AttentionItem[];
  /** The seen ledger: `seenKey` → when the user last had it in front. */
  seen: ReadonlyMap<string, number>;
  /** Local midnight: what is older is Earlier. */
  startOfToday: number;
  /** Quiet places shown, at most. */
  limit: number;
};

/** Each item by where it shows: a round's line when its turn is a round
 *  (a round's own result, or a permission its session asks while the round
 *  runs), else its session's. */
function routeItems(items: AttentionItem[], roundTurnIds: ReadonlySet<string>) {
  const byRound = new Map<string, AttentionItem>();
  const byTask = new Map<string, AttentionItem>();
  for (const item of items) {
    const onRound = item.turnId !== null && roundTurnIds.has(item.turnId);
    if (onRound) {
      // An ask outranks the round's own news.
      if (!byRound.has(item.turnId!) || item.ask)
        byRound.set(item.turnId!, item);
    } else if (item.target.kind === "task" && !byTask.has(item.taskId)) {
      // Items come asks first: a session's ask outranks its news.
      byTask.set(item.taskId, item);
    }
  }
  return { byRound, byTask };
}

interface DocumentRows {
  path: string;
  workspacePath: string;
  isScratchpad: boolean;
  at: number;
  rounds: PromptRound[];
}

/** The recent documents, and any a round ran in, each with its rounds. */
function documentRows(rows: Pick<PlaceRows, "documents" | "rounds">) {
  const documents = new Map<string, DocumentRows>();
  for (const document of rows.documents) {
    const { path, workspacePath, isScratchpad } = document;
    documents.set(path, {
      path,
      workspacePath,
      isScratchpad,
      at: document.lastOpenedAt,
      rounds: [],
    });
  }
  // A round its widget left (deleted, dismissed, edited) is gone from the
  // document, so from its thread too.
  for (const round of rows.rounds.filter(isShownRound)) {
    const document = documents.get(round.documentPath) ?? {
      path: round.documentPath,
      workspacePath: round.workspacePath,
      isScratchpad: false,
      at: 0,
      rounds: [],
    };
    document.rounds.push(round);
    document.at = Math.max(document.at, round.startedAt);
    documents.set(round.documentPath, document);
  }
  return [...documents.values()];
}

function documentPlace(
  { rounds, ...document }: DocumentRows,
  itemByRound: ReadonlyMap<string, AttentionItem>,
): Place {
  // The newest few, and any older one still running or waiting on the user.
  const thread = [...rounds]
    .sort((a, b) => b.startedAt - a.startedAt)
    .filter(
      (round, i) =>
        i < THREAD_ROUNDS || isLiveRound(round) || itemByRound.has(round.turnId),
    )
    .reverse();
  const lines = thread.map((round) =>
    roundLine(round, itemByRound.get(round.turnId)),
  );
  return withState({
    kind: "document" as const,
    key: `document:${document.path}`,
    ...document,
    at: Math.max(document.at, ...lines.map((line) => line.item?.since ?? 0)),
    lines,
    waitingSince: waitingSince(lines),
    runningSince: thread.find(isLiveRound)?.startedAt,
  });
}

function sessionPlace(
  meta: AgentTaskMeta,
  item: AttentionItem | undefined,
  turn: { turnId: string; startedAt: number } | undefined,
  openedAt: number,
): Place {
  const { task } = meta;
  const line = sessionLine(task, item, turn?.turnId);
  const lines = line ? [line] : [];
  return withState({
    kind: "session" as const,
    key: `session:${task.taskId}`,
    meta,
    workspacePath: task.workspacePath,
    at: Math.max(task.updatedAt, openedAt, item?.since ?? 0),
    lines,
    waitingSince: waitingSince(lines),
    runningSince: turn?.startedAt,
  });
}

/** The places as a pure function of the rows — exported for tests. */
export function derivePlaces(rows: PlaceRows): Places {
  const roundTurnIds = new Set(rows.rounds.map((round) => round.turnId));
  const { byRound, byTask } = routeItems(rows.items, roundTurnIds);
  // Every round, left ones too: a widget gone from its document doesn't
  // make its session a place of its own.
  const widgetTasks = new Set(rows.rounds.map((round) => round.taskId));
  // A session's own running turn; a round's shows on its document.
  const running = new Map(
    rows.runningTurns
      .filter((turn) => !roundTurnIds.has(turn.turnId))
      .map((turn) => [turn.taskId, turn]),
  );

  const openedAt = (taskId: string) =>
    rows.seen.get(seenKey({ kind: "task", id: taskId })) ?? 0;

  const places = [
    ...documentRows(rows).map((document) => documentPlace(document, byRound)),
    ...rows.sessions
      // A widget's session is its document's thread — unless it has news
      // of its own (a chat turn, a sign-in), or the user opened its chat.
      .filter(
        ({ task }) =>
          !widgetTasks.has(task.taskId) ||
          byTask.has(task.taskId) ||
          openedAt(task.taskId) > 0,
      )
      .map((meta) =>
        sessionPlace(
          meta,
          byTask.get(meta.task.taskId),
          running.get(meta.task.taskId),
          openedAt(meta.task.taskId),
        ),
      ),
  ];
  places.sort((a, b) => RANK[a.state] - RANK[b.state] || b.at - a.at);
  // The limit trims history: what waits, runs or is new always shows.
  const shown = places.filter(
    (place, i) => i < rows.limit || place.state !== "quiet",
  );
  return summarize(shown, rows.startOfToday);
}

function summarize(shown: Place[], startOfToday: number): Places {
  const isToday = (place: Place) =>
    place.state !== "quiet" || place.at >= startOfToday;
  const lines = shown.flatMap((place) => place.lines);
  return {
    today: shown.filter(isToday),
    earlier: shown.filter((place) => !isToday(place)),
    waiting: lines.filter(needsYou).length,
    running: lines.filter((line) => line.glyph === "running").length,
  };
}
