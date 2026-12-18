/**
 * What a kind of interaction widget adds to the prompt widget's engine
 * (./ui/prompt-blob.tsx). An interaction widget is one that turns into an
 * agent interaction: the prompt widget, and each agent widget kind
 * (../agent-widget). Everything about the interaction is the engine's and
 * the same for every one of them: the card and its height easing, the
 * heading rows and their keyed controls, the session it answers and its
 * tag, the draft (dictation, mentions, the composer's keys), the phases a
 * round goes through (sending, queued, running, a permission, done, an
 * error), Stop and Escape, and the rule that a working widget can't be
 * removed.
 *
 * A kind brings only what is its own:
 *
 * - `head`, the top of the card: while the widget `waiting` on the user
 *   (before its first send), its heading row and what the user works on
 *   (a proposal's fields and answers); once sent, a line saying what it
 *   was, above the round the engine draws.
 * - `submit`: what a send while waiting sends (Enter in the draft, or the
 *   Head's own buttons through `send`); `reply`: what a later reply sends.
 *   The text goes to the session; `shown` is what the card and the
 *   rounds list say was sent.
 * - `onComposerKey`: keys in the draft it takes first (the arrows into its
 *   fields).
 *
 * The prompt widget is the engine with no kind: its own behaviour (the
 * session picker, the trust gate, Edit, the "/" summon and the quoted
 * selection) is what a kind replaces.
 */
import type { ReactNode } from "react";
import type { BlobPhase } from "./state";
import type { PromptWidgetsApi } from "./widgets-service";

/** One send: the text the session gets, what the card shows of it, what
 *  the kind records once it went, and how a Stop before it ran takes it
 *  back. */
export type InteractionSend = {
  text: string;
  shown: string;
  /** What goes back into the draft if it is taken back: what was typed
   *  for it (a note, a reply). */
  typed: string;
  /** Once the send went: the kind records it (the proposal's answer). */
  onSent?: () => void;
  /** Taken back before it ran: what the kind's `withdrawn` puts back (the
   *  proposal's state from before its answer). Plain data, kept by the
   *  widgets service, so the take-back outlives the card. */
  restore?: unknown;
};

export interface InteractionHeadProps {
  phase: BlobPhase;
  /** Whether the widget waits on the user (the kind's `waiting`). */
  waiting: boolean;
  /** Whether its session can still take a send. */
  live: boolean;
  /** The heading row, as every face of the widget draws it: the session's
   *  harness mark, `content`, the session's tag and ✕. */
  heading(content: ReactNode): ReactNode;
  /** Send what `make` composes from the draft's text (the note), as a
   *  send while waiting: a button of the Head's (Accept, Decline). */
  send(make: (note: string) => InteractionSend | null): void;
}

export interface InteractionKind {
  /** The top of the card. A render function, not a component: the kind
   *  closes over its instance's data, and a component made per render
   *  would remount (losing a field's focus) on each. */
  head(props: InteractionHeadProps): ReactNode;
  /** It waits on the user: the Head is open, and the draft is a note. */
  waiting: boolean;
  /** The draft's placeholder while it waits (a translation key, with a
   *  `…Dictation` variant naming the hold key). */
  placeholder: string;
  /** The draft's placeholder once its session can't take a send (a
   *  translation key). */
  endedPlaceholder: string;
  /** The session it answers: every send goes there. */
  taskId: string;
  /** Whether that session can still take a send; the draft is closed
   *  once it can't. */
  live: boolean;
  /** Enter in the draft while it waits: what it sends (as the Head's own
   *  submit would), or null for nothing. */
  submit(note: string): InteractionSend | null;
  /** A reply typed once it was sent: what it sends. */
  reply(text: string): InteractionSend;
  /** A send of its taken back before it ran (Stop): put back what it
   *  recorded, from the send's `restore`. */
  withdrawn?(restore: unknown): void;
  /** A key in the draft, before the engine's: true when the kind took it. */
  onComposerKey?(key: string, draft: string): boolean;
}

/**
 * A kind's queued send taken back (a Stop withdrew it before it ran): the
 * kind puts back what the send recorded, and what was typed for it goes
 * back into the draft — a draft already being typed wins — as a withdrawn
 * prompt comes back to the prompt widget's. Read off the widgets service,
 * so it works from whichever card is mounted now.
 */
export function takeBackSend(
  prompts: Pick<PromptWidgetsApi, "get" | "holdTakeBack">,
  blobId: string,
  kind: Pick<InteractionKind, "withdrawn"> | undefined,
  draft: { read(): string; write(text: string): void },
): void {
  const { takeBack } = prompts.get(blobId);
  if (!takeBack) return;
  prompts.holdTakeBack(blobId, null);
  kind?.withdrawn?.(takeBack.restore);
  draft.write(draft.read() || takeBack.typed);
}
