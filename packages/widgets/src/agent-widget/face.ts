/**
 * What a kind of agent widget draws, and what its node view (made for each
 * kind by `createAgentWidgetView`) hands it.
 *
 * An agent widget is an interaction widget (../prompt/interaction-kind.ts):
 * once the user acts on it, it is the prompt widget's interaction — the
 * same card, heading rows, reply draft (dictation, mentions, keys), round,
 * Stop and session tag, drawn by the same engine. A face draws only the
 * head: while the widget waits on the user, what they work on (a
 * proposal's fields and answers) under the heading row it is handed; once
 * they acted, a line saying what it was. Reading the file, the session,
 * the reply's heading line and writing the state back are the node
 * view's (./node-view.tsx), the same for every kind.
 */
import type { ComponentType, ReactNode } from "react";
import type { BlobPhase } from "../prompt/state";

/** An answer: the state it records, and the reply it sends (after the
 *  widget's heading line). `shown` is what the card and the rounds list say
 *  was sent; without it, the widget's title. */
export type AgentWidgetAnswer<State> = { state: State; reply: string; shown?: string };

export interface AgentWidgetFaceProps<Data, State> {
  data: Data;
  state: State | null;
  /** Record the user's work on it (an edit): written into the file. */
  update(state: State): void;
  /** Answer it: `make` gets what is typed in the reply draft (the note an
   *  answer takes along) and gives the answer, or null for none. */
  answer(make: (note: string) => AgentWidgetAnswer<State> | null): void;
  /** Whether its session can still take an answer; false once it ended. */
  live: boolean;
  /** Whether it waits on the user (the face's `waiting`). */
  waiting: boolean;
  /** The round's phase, as the engine draws it below the head. */
  phase: BlobPhase;
  /** The heading row every face of the widget draws: the session's harness
   *  mark, `heading`, then the session's tag and ✕. */
  header(heading: ReactNode): ReactNode;
}

export interface AgentWidgetFace<Data = never, State = never> {
  /** The translation key naming the kind ("Proposal"). */
  label: string;
  Face: ComponentType<AgentWidgetFaceProps<Data, State>>;
  /** Whether it still waits on the user: its head is open until then. */
  waiting(state: State | null): boolean;
  /** Enter in the reply draft while it waits: the answer it gives, as its
   *  own submit would, with the typed `note` at the end of the reply. */
  submit(data: Data, state: State | null, note: string): AgentWidgetAnswer<State>;
  /** A sent answer taken back (Stop before it ran): the state it waits
   *  in again. */
  reopen(state: State): State;
}
