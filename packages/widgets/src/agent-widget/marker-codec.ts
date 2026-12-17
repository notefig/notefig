/**
 * The on-disk form of a widget an agent placed (MET-322): one HTML comment,
 * a head line naming it, then its content as JSON.
 *
 *     <!-- notefig:widget kind="proposal" id="w_1a2b" task="task_9f8e"
 *     {
 *       "title": "New Linear ticket",
 *       "fields": [ … ],
 *       "state": { "decision": "accepted" }
 *     }
 *     -->
 *
 * A comment for the reason the prompt widget's marker is one
 * (../prompt/marker-codec.ts): the file is the user's, and every other
 * markdown tool shows it as nothing. Unlike that marker it carries the
 * content, not only ids: the widget is whole wherever the file goes. `task`
 * names the agent session that placed it, which acting on it prompts; `id`
 * is the instance, which the reply names so the agent knows which widget
 * answered; `turn`, once the user acted, is the turn that reply started,
 * which the widget follows as it runs.
 *
 * The body is the kind's data with the user's `state` beside it, written
 * with `>` escaped (`>`, still the same JSON) so no value can end the
 * comment early. Ids and kinds are a closed charset, as the prompt marker's.
 */

const SENTINEL = "notefig:widget";
const ID = String.raw`[A-Za-z0-9_-]+`;
const KIND = String.raw`[a-z][a-z0-9_-]*`;

const HEAD = String.raw`${SENTINEL}\s+kind="(${KIND})"\s+id="(${ID})"\s+task="(${ID})"(?:\s+turn="(${ID})")?`;

/** The comment's inner text: the head line, a newline, the JSON body. */
const DATA_PATTERN = new RegExp(String.raw`^\s*${HEAD}[ \t]*\r?\n([\s\S]*?)\s*$`);

/** Any of our comments in a file, body and all. */
const GLOBAL_PATTERN = new RegExp(String.raw`<!--\s*${SENTINEL}\s[\s\S]*?-->`, "g");

/** Whether a comment's inner text is ours at all — a head that names a
 *  kind, however its body reads. Lets a broken body stay in the file as
 *  the user's, untouched. */
const OURS_PATTERN = new RegExp(String.raw`^\s*${SENTINEL}\s`);

export interface AgentWidgetMarker {
  kind: string;
  id: string;
  taskId: string;
  /** The turn the user's reply started, once they acted on it. */
  turnId?: string | null;
  /** The kind's data, as the agent placed it (unvalidated: the kind's
   *  schema judges it where it is drawn). */
  data: Record<string, unknown>;
  /** What the user did with it, or null before they did anything. */
  state: Record<string, unknown> | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A comment's inner text read as one of ours, or null when it isn't one or
 *  its body is not a JSON object. */
export function parseAgentWidgetData(data: string): AgentWidgetMarker | null {
  const match = DATA_PATTERN.exec(data);
  if (!match) return null;
  let body: unknown;
  try {
    body = JSON.parse(match[5]);
  } catch {
    return null;
  }
  if (!isObject(body)) return null;
  const { state, ...rest } = body;
  return {
    kind: match[1],
    id: match[2],
    taskId: match[3],
    turnId: match[4] ?? null,
    data: rest,
    state: isObject(state) ? state : null,
  };
}

/** Whether a comment's inner text claims to be one of ours. */
/** The kind a comment's head names, however its body reads; null when
 *  the head names none. */
export function agentWidgetKindOf(data: string): string | null {
  return new RegExp(String.raw`^\s*${SENTINEL}\s+kind="(${KIND})"`).exec(data)?.[1] ?? null;
}

export function isAgentWidgetData(data: string): boolean {
  return OURS_PATTERN.test(data);
}

/** The comment for a widget, or null when its ids or kind aren't ours to
 *  write (a value from anywhere but a mint). */
export function serializeAgentWidget(marker: AgentWidgetMarker): string | null {
  const minted = new RegExp(String.raw`^${ID}$`);
  if (!new RegExp(String.raw`^${KIND}$`).test(marker.kind)) return null;
  if (!minted.test(marker.id) || !minted.test(marker.taskId)) return null;
  if (marker.turnId && !minted.test(marker.turnId)) return null;
  const body = marker.state ? { ...marker.data, state: marker.state } : marker.data;
  const json = JSON.stringify(body, null, 2).replace(/>/g, "\\u003e");
  return `<!-- ${SENTINEL} kind="${marker.kind}" id="${marker.id}" task="${marker.taskId}"${marker.turnId ? ` turn="${marker.turnId}"` : ""}\n${json}\n-->`;
}

/** The file with our widgets taken out — for callers asking whether the
 *  user put anything in it (see stripPromptMarkers). */
export function stripAgentWidgets(markdown: string): string {
  return markdown.replace(GLOBAL_PATTERN, "");
}

/** A fresh instance id. */
export function mintAgentWidgetId(): string {
  return `w_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
