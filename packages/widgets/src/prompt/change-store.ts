/**
 * What each agent session changed in each document — the review half of
 * the prompt widgets' state, owned by the prompt service
 * (./widgets-service.ts, `prompts.review`). A change belongs to the session
 * that wrote it, whichever widget (or the chat) sent the prompt; the
 * session's next turn that writes to the document replaces them there.
 * One session's changes are shown at a time (`reviewing`): the widget's
 * file chip turns them on and off.
 *
 * One copy, read one way. At startup it takes up what the app saved; from
 * then on the editor holding a document maps its changes through every
 * transaction (./change-tracking.ts) and writes them back here, and the app
 * keeps the saved copy in step. Changes are positions in the document they
 * were mapped onto, so those of a document no editor holds — saved by an
 * earlier run, or left by an editor that closed — wait `unchecked` until an
 * editor opens it and checks its fingerprint: the same document takes them
 * up, a changed one drops them.
 *
 * This knows nothing about who decides a change belongs to a session (the
 * app, via PROMPT_CHANGE_META on the transaction) or how changes look
 * (./change-gutter.ts): it is the contract between those two.
 */
/**
 * Transaction meta naming the session a transaction's edits belong to. The
 * app sets it on the adoption transaction that brings an agent's write into
 * the editor; every range the transaction's steps touch is recorded as a
 * change by that session.
 */
export const PROMPT_CHANGE_META = "notefigPromptChange";

export type PromptChangeAttribution = { taskId: string; turnId: string };

/**
 * One changed span. `from === to` marks a pure deletion — nothing is left to
 * highlight, but the spot where content went is still a change to review.
 */
export type PromptChange = PromptChangeAttribution & {
  from: number;
  to: number;
};

/** A document's changes, with the fingerprint of the document they were
 *  mapped onto — they only mean something against that document. */
export type SavedReviewRanges = {
  fingerprint: string;
  changes: PromptChange[];
};

/** Where review ranges are kept between runs, by document. */
export interface ReviewRangeStore {
  /** Every document's saved ranges, once what was stored has loaded. */
  loadAll(): Promise<ReadonlyMap<string, SavedReviewRanges>>;
  save(documentPath: string, saved: SavedReviewRanges): void;
}

/** Keeps nothing: for a service with no app behind it. */
export const NO_SAVED_REVIEW_RANGES: ReviewRangeStore = {
  loadAll: async () => new Map(),
  save() {},
};

export type PromptReview = ReturnType<typeof createPromptReview>;

const EMPTY: readonly PromptChange[] = Object.freeze([]);

type Entry = { changes: readonly PromptChange[]; unchecked: string | null };

export function createPromptReview(saved: ReviewRangeStore) {
  const byDocument = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  /** What was last saved per document, so an unchanged save is skipped. */
  const lastSaved = new Map<string, string>();
  let reviewing: string | null = null;

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  void saved
    .loadAll()
    .then((documents) => {
      for (const [documentPath, { fingerprint, changes }] of documents) {
        // An editor that already tracks changes of its own keeps them.
        if (byDocument.get(documentPath)?.changes.length) continue;
        byDocument.set(documentPath, { changes, unchecked: fingerprint });
      }
      if (documents.size > 0) emit();
    })
    .catch((error) => {
      console.error("Failed to load review ranges:", error);
    });

  return {
    /** A document's changes. Stable: the same array until they change. */
    changes: (documentPath: string): readonly PromptChange[] =>
      byDocument.get(documentPath)?.changes ?? EMPTY,
    /** The fingerprint of the document saved changes were mapped onto,
     *  while no editor has checked them; null once one has. */
    unchecked: (documentPath: string): string | null =>
      byDocument.get(documentPath)?.unchecked ?? null,
    /** The editor holding the document wrote its changes: checked. */
    set(documentPath: string, changes: readonly PromptChange[]): void {
      const current = byDocument.get(documentPath);
      if (current?.changes === changes && current.unchecked === null) return;
      // Kept even when empty: an editor has said what this document's
      // changes are, and that outranks anything saved for it.
      byDocument.set(documentPath, { changes, unchecked: null });
      emit();
    },
    /** No editor holds the document any more: its changes wait unchecked
     *  against `fingerprint` until one does. */
    release(documentPath: string, fingerprint: string): void {
      const current = byDocument.get(documentPath);
      if (current) byDocument.set(documentPath, { ...current, unchecked: fingerprint });
    },
    /** Keep a document's changes past this run. */
    save(documentPath: string, ranges: SavedReviewRanges): void {
      const key = JSON.stringify(ranges);
      if (lastSaved.get(documentPath) === key) return;
      lastSaved.set(documentPath, key);
      saved.save(documentPath, ranges);
    },
    /** A session's changed spans, per document. */
    counts(taskId: string): Map<string, number> {
      const counts = new Map<string, number>();
      for (const [documentPath, { changes }] of byDocument) {
        const count = changes.filter((change) => change.taskId === taskId).length;
        if (count > 0) counts.set(documentPath, count);
      }
      return counts;
    },
    /** The one session whose changes are shown, or null. Showing another's
     *  hides this one's. */
    reviewing: (): string | null => reviewing,
    setReviewing(taskId: string | null): void {
      if (reviewing === taskId) return;
      reviewing = taskId;
      emit();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
