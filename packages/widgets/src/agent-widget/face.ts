/**
 * What a kind of agent widget draws, and what its node view (made for each
 * kind by `createAgentWidgetView`) hands it.
 * A face draws the kind's data and the user's state; everything shared —
 * reading the file, the session it answers to, the reply's heading, writing
 * the state back, the card, the heading row's chrome, the reply row and
 * what became of the reply — is the node view's (./node-view.tsx), the same
 * for every kind and laid out as the prompt widget's.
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
  /** The heading row, one line: the session's harness logo, the face's
   *  `heading`, then the session's tag and Remove. */
  header(heading: ReactNode): ReactNode;
  /** What is typed in the reply row: while it waits on the user, the note
   *  that goes with the answer (Enter there answers, by `submit`). */
  note: string;
  /** The reply row, the card's last row, as the prompt widget's. */
  composer: ReactNode;
  /** Once something was sent: how the session is taking it, drawn as the
   *  prompt widget draws its round (running, a permission, the answer). */
  reply: ReactNode;
}

export interface AgentWidgetFace<Data = never, State = never> {
  /** The translation key naming the kind ("Proposal"). */
  label: string;
  Face: ComponentType<AgentWidgetFaceProps<Data, State>>;
  /** Whether it still waits on the user: the card is raised until then. */
  waiting(state: State | null): boolean;
  /** Enter in the reply row while it waits: the answer it gives, as its
   *  own submit would, with the typed `note` at the end of the reply. */
  submit(data: Data, state: State | null, note: string): { state: State; reply: string };
}
