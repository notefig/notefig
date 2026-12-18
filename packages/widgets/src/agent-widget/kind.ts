/**
 * What a kind of agent widget is, worker-safe (no React): when the agent
 * should reach for it, what the agent hands it, what the user's acting on
 * it records, and what names one instance. Each kind defines one in its
 * own folder (./kinds/<kind>/kind.ts); the placing tool reads `use` and
 * `data`, the widget reads `data` and `state` from the file.
 */
import type { z } from "zod";

export interface AgentWidgetKind<Data = unknown, State = unknown> {
  /** The name in the file's comment and the placing tool's `kind`: a
   *  closed charset (lowercase letters, digits, `_`, `-`). */
  kind: string;
  /** When the agent should use it, and what `data` holds: listed in the
   *  placing tool's description. */
  use: string;
  data: z.ZodType<Data, z.ZodTypeDef, unknown>;
  state: z.ZodType<State, z.ZodTypeDef, unknown>;
  /** The few words naming one instance: its heading, and how a reply to
   *  the session refers to it. */
  title(data: Data): string;
}

/** The identity helper a kind is declared with, for the inference. */
export function defineAgentWidgetKind<Data, State>(kind: AgentWidgetKind<Data, State>): AgentWidgetKind<Data, State> {
  return kind;
}

/** The most a note sent with an answer holds: the reply row takes no more
 *  while a widget waits on the user, whose state may keep it. */
export const AGENT_WIDGET_NOTE_LIMIT = 2000;

/** A schema's message when a string runs past its limit: the placing tool
 *  hands it to the agent, which shortens and calls again. */
export function shorten(what: string, limit: number): string {
  return `${what} is at most ${limit} characters — shorten it and call again`;
}
