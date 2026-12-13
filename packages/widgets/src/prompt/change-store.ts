/**
 * What each prompt widget's rounds changed in each document — the review
 * half of the widget's state, owned by the prompt service
 * (./widgets-service.ts, `prompts.review`) and governed by its rules: keyed
 * by ids that never recur, and gone the moment the widget binds a different
 * turn (a new send, a dismiss, an edit — the service discards them).
 *
 * One copy, read one way. At startup it takes up what the app saved
 * (MET-251); from then on the editor holding a document maps its changes
 * through every transaction (./change-tracking.ts) and writes them back
 * here, and the app keeps the saved copy in step. Changes are positions in
 * the document they were mapped onto, so those of a document no editor
 * holds — saved by an earlier run, or left by an editor that closed — wait
 * `unchecked` until an editor opens it and checks its fingerprint: the
 * same document takes them up, a changed one drops them. Until then they
 * count as they are — the widget's face reads the same counts whether a
 * document is open or not.
 *
 * This knows nothing about who decides a change belongs to a round (the
 * app, via PROMPT_CHANGE_META on the transaction) or how changes look
 * (./change-gutter.ts): it is the contract between those two.
 */
import { useMemo, useSyncExternalStore } from "react";

/**
 * Transaction meta naming the round a transaction's edits belong to. The
 * app sets it on the adoption transaction that brings an agent's write into
 * the editor; every range the transaction's steps touch is recorded as a
 * change by that round.
 */
export const PROMPT_CHANGE_META = "notefigPromptChange";

export type PromptChangeAttribution = { blobId: string; turnId: string };

/**
 * One changed span. `from === to` marks a pure deletion — nothing is left to
 * highlight, but the spot where content went is still a change to review.
 */
export type PromptChange = PromptChangeAttribution & {
  from: number;
  to: number;
};

/** A document's review ranges, with the fingerprint of the document they
 *  were mapped onto — they only mean something against that document. */
export type SavedReviewRanges = {
  fingerprint: string;
  changes: PromptChange[];
};

/** Where review ranges are kept between runs. */
export interface ReviewRangeStore {
  /** Every document's saved ranges, once what was stored has loaded. */
  loadAll(): Promise<ReadonlyMap<string, SavedReviewRanges>>;
  save(documentPath: string, saved: SavedReviewRanges): void;
  /** Drop every range a widget's rounds made, in every document. */
  forget(blobId: string): void;
}

/** Keeps nothing: for a service with no app behind it. */
export const NO_SAVED_REVIEW_RANGES: ReviewRangeStore = {
  loadAll: async () => new Map(),
  save() {},
  forget() {},
};

export type PromptReview = ReturnType<typeof createPromptReview>;

const EMPTY: readonly PromptChange[] = Object.freeze([]);

type Entry = { changes: readonly PromptChange[]; unchecked: string | null };

/** A document's move: its path before and after. */
export type DocumentMove = { from: string; to: string };

export function createPromptReview(saved: ReviewRangeStore) {
  const byDocument = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  /** What was last saved per document, so an unchanged save is skipped. */
  const lastSaved = new Map<string, string>();
  let reviewing: string | null = null;
  /** The color slot of the session the widget under review belongs to. */
  let reviewingSlot: number | null = null;
  /**
   * Documents moved while an editor still held them at the old path: what
   * that editor reads and says about the old path until it lets go
   * (`release`, its last word) is about the new one.
   */
  const forwards = new Map<string, string>();
  const current = (documentPath: string) => forwards.get(documentPath) ?? documentPath;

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
      byDocument.get(current(documentPath))?.changes ?? EMPTY,
    /** The fingerprint of the document saved changes were mapped onto,
     *  while no editor has checked them; null once one has. */
    unchecked: (documentPath: string): string | null =>
      byDocument.get(current(documentPath))?.unchecked ?? null,
    /** The editor holding the document wrote its changes: checked. */
    set(path: string, changes: readonly PromptChange[]): void {
      const documentPath = current(path);
      const held = byDocument.get(documentPath);
      if (held?.changes === changes && held.unchecked === null) return;
      // Kept even when empty: an editor has said what this document's
      // changes are, and that outranks anything saved for it.
      byDocument.set(documentPath, { changes, unchecked: null });
      emit();
    },
    /** No editor holds the document any more: its changes wait unchecked
     *  against `fingerprint` until one does. */
    release(path: string, fingerprint: string): void {
      const documentPath = current(path);
      forwards.delete(path);
      const held = byDocument.get(documentPath);
      if (held) byDocument.set(documentPath, { ...held, unchecked: fingerprint });
    },
    /** Documents moved: their changes are the new path's, and an editor
     *  still open at an old path speaks for the new one until it closes.
     *  What was saved follows through the app's own record of the move. */
    move(moves: readonly DocumentMove[]): void {
      let changed = false;
      for (const { from, to } of moves) {
        const entry = byDocument.get(from);
        const saved = lastSaved.get(from);
        byDocument.delete(from);
        lastSaved.delete(from);
        changed ||= entry !== undefined;
        // Moved over a document an editor holds: that editor's changes
        // stand, and what was mapped onto the other document goes.
        if (byDocument.get(to)?.unchecked === null) continue;
        for (const [old, target] of forwards) if (target === from) forwards.set(old, to);
        // Held (checked, not yet released): an editor is open at `from`.
        if (entry?.unchecked === null) forwards.set(from, to);
        if (saved !== undefined) lastSaved.set(to, saved);
        if (entry) byDocument.set(to, entry);
      }
      if (changed) emit();
    },
    /** Keep a document's changes past this run. */
    save(path: string, ranges: SavedReviewRanges): void {
      const documentPath = current(path);
      const key = JSON.stringify(ranges);
      if (lastSaved.get(documentPath) === key) return;
      lastSaved.set(documentPath, key);
      saved.save(documentPath, ranges);
    },
    /** Forget every change a widget's rounds made, in every document. */
    discard(blobId: string): void {
      // Nothing left to review once the changes are gone.
      let changed = reviewing === blobId;
      if (changed) {
        reviewing = null;
        reviewingSlot = null;
      }
      for (const [documentPath, entry] of byDocument) {
        const kept = entry.changes.filter((change) => change.blobId !== blobId);
        if (kept.length === entry.changes.length) continue;
        changed = true;
        byDocument.set(documentPath, { ...entry, changes: kept });
      }
      saved.forget(blobId);
      if (changed) emit();
    },
    /** A widget's changed spans, per document. */
    counts(blobId: string): Map<string, number> {
      const counts = new Map<string, number>();
      for (const [documentPath, { changes }] of byDocument) {
        const count = changes.filter((change) => change.blobId === blobId).length;
        if (count > 0) counts.set(documentPath, count);
      }
      return counts;
    },
    /** The one widget under review, or null. Review is a mode, not a
     *  filter: only that widget's changes are marked in the documents, and
     *  starting a review on another widget ends this one. */
    reviewing: (): string | null => reviewing,
    /** The color slot of the reviewed widget's session — the marks are
     *  drawn in it — or null when there is none to draw in. */
    reviewingSlot: (): number | null => reviewingSlot,
    /** Start (or end, with null) a widget's review. The widget hands over
     *  its session's color slot, which it reads off its bound task. */
    setReviewing(blobId: string | null, colorSlot?: number | null): void {
      const slot = blobId === null ? null : (colorSlot ?? null);
      if (reviewing === blobId && reviewingSlot === slot) return;
      reviewing = blobId;
      reviewingSlot = slot;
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

/** Live `review.counts` for a widget's face. */
export function usePromptChangeCounts(
  review: PromptReview,
  blobId: string,
): Map<string, number> {
  // The snapshot is a string so useSyncExternalStore can compare it by
  // value — a fresh Map per read would re-render forever.
  const key = useSyncExternalStore(review.subscribe, () =>
    JSON.stringify([...review.counts(blobId)]),
  );
  return useMemo(
    () => new Map(JSON.parse(key) as Array<[string, number]>),
    [key],
  );
}
