/**
 * What a kind of agent widget draws, and what the one node view hands it.
 * A face draws the kind's data and the user's state; everything shared —
 * reading the file, the session it answers to, the reply's heading, writing
 * the state back — is the node view's (./node-view.tsx), the same for every
 * kind.
 */
import type { ComponentType, ReactNode } from "react";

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
  /** The shared top row (which session placed it), with the face's own
   *  bits at its end. */
  header(extra?: ReactNode): ReactNode;
  /** Once the user acted: how the session is taking the reply (running,
   *  waiting on a permission, what it said when done), for the face to show
   *  where it says what became of the reply. */
  reply: ReactNode;
}

export interface AgentWidgetFace<Data = never, State = never> {
  /** The translation key naming the kind ("Proposal"), shown in its header. */
  label: string;
  Face: ComponentType<AgentWidgetFaceProps<Data, State>>;
}
