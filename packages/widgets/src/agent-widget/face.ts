/**
 * What a kind of agent widget draws, and what the one node view hands it.
 * A face draws the kind's data and the user's state; everything shared —
 * reading the file, the session it answers to, the reply's heading, writing
 * the state back, the card, the heading row's chrome, the reply row and
 * what became of the reply — is the node view's (./node-view.tsx), the same
 * for every kind and laid out as the prompt widget's.
 */
import type { ComponentType, ReactNode } from "react";

/** How the heading row's mark (the session's harness logo) is tinted, as
 *  the prompt widget tints its answer's: waiting on the user, or done. */
export type AgentWidgetTone = "asking" | "accepted" | "declined";

export interface AgentWidgetFaceProps<Data, State> {
  data: Data;
  state: State | null;
  /** Record the user's work on it (an edit): written into the file. */
  update(state: State): void;
  /** The user acted on it: the session is sent `reply` (after the widget's
   *  heading line), and `state` is recorded as what was done. */
  act(state: State, reply: string): void;
  /** Whether its session can still take a reply; false once it ended. */
  live: boolean;
  /** The heading row, as the prompt widget's: the session's mark (tinted by
   *  `tone`), the face's `heading`, its `extra` controls, then the
   *  session's tag and Remove. */
  header(heading: ReactNode, options?: { tone?: AgentWidgetTone; extra?: ReactNode }): ReactNode;
  /** What is typed in the reply row: before acting, the note that goes
   *  with the answer. */
  note: string;
  /** The reply row, the card's last row, as the prompt widget's. */
  composer: ReactNode;
  /** Once the user acted: how the session is taking the reply, drawn as
   *  the prompt widget draws its round (running, a permission, the answer). */
  reply: ReactNode;
}

export interface AgentWidgetFace<Data = never, State = never> {
  /** The translation key naming the kind ("Proposal"). */
  label: string;
  Face: ComponentType<AgentWidgetFaceProps<Data, State>>;
}
