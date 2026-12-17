/**
 * Off-thread markdown ↔ ProseMirror-doc conversion, behind the same call
 * shape as calling the codec directly — just promise-based:
 *
 *   const doc = await parseMarkdown(markdown);
 *   const { markdown, hash } = await serializeDoc(doc, previous);
 *
 * Conversion runs in a Web Worker; if the worker cannot boot (or dies), the
 * identical codec runs inline on the main thread so behavior never changes,
 * only where the work happens.
 */

import type { JSONContent } from "@tiptap/core";
import type { MarkdownWorkerApi } from "@/workers/markdown-codec.worker";
import type { MergedMarkdown } from "@/modules/sync/sync-merge";
import type { FileUnit, PeerUnit } from "@/modules/sync/sync-units";
import type { SavedFile } from "@/utils/markdown-units";
import {
  createWorkerClient,
  WorkerRpcError,
  type WorkerClient,
} from "@notefig/worker";

export interface SerializedDoc {
  markdown: string;
  hash: string;
  /** What the next save keeps bytes against. */
  saved: SavedFile;
}

type Converter = WorkerClient<MarkdownWorkerApi>;

async function createInlineConverter(): Promise<Converter> {
  const { createMarkdownCodec } =
    await import("@/components/editor/markdown-codec");
  const { renderMarkdownHtml } = await import("@/utils/markdown-html");
  const codec = createMarkdownCodec();
  return {
    parse: async (markdown: string) => codec.parse(markdown),
    serialize: async (doc: JSONContent, previous: SavedFile | null = null) => {
      const { serializeKeeping } = await import("@/utils/markdown-units");
      return serializeKeeping(codec, doc, previous);
    },
    renderHtml: async (markdown: string) => renderMarkdownHtml(markdown),
    merge: async (base: string, ours: string, theirs: string, won?: string[]) => {
      const { mergeWon } = await import("@/modules/sync/sync-merge");
      return mergeWon(base, ours, theirs, won, codec.parseDoc);
    },
    fileUnits: async (markdown: string) => {
      const { fileUnitsOf } = await import("@/modules/sync/sync-units");
      return fileUnitsOf(codec.parseDoc(markdown));
    },
    peerUnits: async (markdown: string, keys: string[]) => {
      const { peerUnitsOf } = await import("@/modules/sync/sync-units");
      return peerUnitsOf(codec.parseDoc(markdown), keys);
    },
  };
}

async function bootConverter(): Promise<Converter> {
  try {
    const worker = new Worker(
      new URL("../workers/markdown-codec.worker.ts", import.meta.url),
      { type: "module" },
    );
    const { client, ready } = createWorkerClient<MarkdownWorkerApi>(worker);
    await ready;
    return client;
  } catch (error) {
    console.error(
      "[markdown-conversion] Worker failed to boot, converting on the main thread:",
      error,
    );
    return createInlineConverter();
  }
}

let converterPromise: Promise<Converter> | null = null;

function getConverter(): Promise<Converter> {
  if (!converterPromise) {
    const boot = bootConverter();
    converterPromise = boot;
    // If even the inline fallback failed to load (e.g. a dev server whose
    // dep cache went stale mid-session), don't pin the rejection forever —
    // let the next conversion attempt boot fresh.
    boot.catch(() => {
      if (converterPromise === boot) {
        converterPromise = null;
      }
    });
  }
  return converterPromise;
}

/** Retries on the inline converter if the worker died mid-call. */
async function withConverter<R>(
  call: (converter: Converter) => Promise<R>,
): Promise<R> {
  const converter = await getConverter();
  try {
    return await call(converter);
  } catch (error) {
    if (error instanceof WorkerRpcError && error.workerDead) {
      console.error(
        "[markdown-conversion] Worker died, switching to main-thread conversion:",
        error,
      );
      converterPromise = createInlineConverter();
      return call(await converterPromise);
    }
    throw error;
  }
}

export function parseMarkdown(markdown: string): Promise<JSONContent> {
  return withConverter((c) => c.parse(markdown));
}

/** `doc` as markdown; with `previous`, the file as last known, every unit
 *  that didn't change keeps its bytes (`utils/markdown-units.ts`). */
export function serializeDoc(doc: JSONContent, previous: SavedFile | null = null): Promise<SerializedDoc> {
  return withConverter((c) => c.serialize(doc, previous));
}

/** Chat/LLM output markdown → HTML, off the main thread. */
export function renderMarkdown(markdown: string): Promise<string> {
  return withConverter((c) => c.renderHtml(markdown));
}

/** Sync's three-way merge of a markdown file, `theirs` holding but for
 *  the units of ours the keys in `won` name (`modules/sync/sync-merge.ts`),
 *  off the main thread. */
export function mergeMarkdownOffThread(base: string, ours: string, theirs: string, won?: string[]): Promise<MergedMarkdown> {
  return withConverter((c) => c.merge(base, ours, theirs, won));
}

/** Test hook: force a fresh boot (e.g. after stubbing Worker). */
/** A markdown file's units as sync's claims see them
 *  (`modules/sync/sync-units.ts`), off the main thread. */
export function fileUnitsOffThread(markdown: string): Promise<FileUnit[]> {
  return withConverter((c) => c.fileUnits(markdown));
}

/** The units of another device's copy of a file that `keys` name, with
 *  their nodes (`modules/sync/sync-units.ts`), off the main thread. */
export function peerUnitsOffThread(markdown: string, keys: string[]): Promise<PeerUnit[]> {
  return withConverter((c) => c.peerUnits(markdown, keys));
}

export function resetConverterForTests(): void {
  converterPromise = null;
}

/**
 * Per-file sync pipeline. Everything stateful about keeping one markdown
 * file and one editor document in agreement lives here — the editor-side
 * hook only wires editor events in and `setContent` out.
 *
 * Save semantics: every `pushUpdate` ships as it comes; at most one
 * serialize+write is in flight, and edits arriving meanwhile collapse into
 * a single fresh snapshot when it completes (backpressure, no timers).
 */
export class DocumentSync {
  private saving = false;
  private dirty = false;
  private closed = false;
  /** Bumped on adoption so an in-flight serialization of a replaced
   * document is discarded instead of written. */
  private generation = 0;
  private getSnapshot: (() => JSONContent) | null = null;

  /** Markdown the file is known to contain (last write or loaded/adopted
   * content) and its hash. Answers external-change checks with a string
   * compare instead of re-serializing the doc per watcher event. */
  private lastMarkdown: string | null = null;
  private lastHash: string | null = null;
  /** The file as last loaded, adopted or saved, for the next save to keep
   *  the bytes of what didn't change. */
  private saved: SavedFile | null = null;

  /** Persists a serialization and its hash to `target`; assigned by the
   *  editor-side hook. */
  writer: ((markdown: string, hash: string, target: string) => Promise<void>) | null =
    null;

  /** Where saves land: the document's path, until the file moves out from
   *  under its editor (`retargetDocumentSync`). */
  target: string;

  /** Resolvers waiting for the pipeline to drain (whenClean). */
  private cleanWaiters: (() => void)[] = [];

  /** Pushes edits still sitting in the autosave debounce window into the
   * pipeline; assigned by the editor-side hook. Called by `disposeEditor`
   * BEFORE the editor is destroyed — the hook's own teardown flush runs
   * after disposal on the tab-close path, when the snapshot is gone. */
  flushPendingEdits: (() => void) | null = null;

  constructor(readonly path: string) {
    this.target = path;
  }

  /** Whether a save is pending/in-flight for this document. */
  isDirty(): boolean {
    return this.dirty || this.saving;
  }

  /**
   * Resolves once no save is pending or in flight — i.e. when a disk write
   * started after this point cannot be racing an autosave of this document.
   * Capture the promise BEFORE disposing the editor: closeDocumentSync
   * drops the sync from the registry, but a captured promise still resolves
   * when the final write lands.
   */
  whenClean(): Promise<void> {
    if (!this.isDirty()) return Promise.resolve();
    return new Promise((resolve) => {
      this.cleanWaiters.push(resolve);
    });
  }

  private resolveCleanWaiters(): void {
    const waiters = this.cleanWaiters;
    this.cleanWaiters = [];
    waiters.forEach((resolve) => resolve());
  }

  /** Establish the file-content baseline once; later saves keep it fresh. */
  ensureBaseline(fileContent: string, contentHash?: string): void {
    if (this.lastMarkdown === null) {
      this.lastMarkdown = fileContent;
      this.lastHash = contentHash ?? null;
      this.saved = { source: fileContent };
    }
  }

  /**
   * Whether file state warrants replacing the editor document. False while
   * no baseline exists (content still loading) and for hash churn over
   * unchanged content — replacing the doc then would only reset the caret.
   * trimEnd: files conventionally end with a newline the serializer never
   * emits; that difference alone is not a content change.
   */
  needsAdoption(contentHash: string, fileContent: string): boolean {
    if (this.lastHash === null && this.lastMarkdown === null) return false;
    if (contentHash === this.lastHash) return false;
    if (
      this.lastMarkdown !== null &&
      this.lastMarkdown.trimEnd() === fileContent.trimEnd()
    ) {
      this.lastHash = contentHash;
      return false;
    }
    return true;
  }

  /**
   * Parse external content for adoption. Returns null when local edits are
   * pending — the user's typing wins and its save overwrites the external
   * change (last-writer-wins). Does not mutate sync state; call
   * `commitAdoption` after the editor document has been replaced.
   */
  async prepareAdoption(fileContent: string): Promise<JSONContent | null> {
    const doc = await parseMarkdown(fileContent);
    if (this.saving || this.dirty) return null;
    return doc;
  }

  /** Record that the editor now holds the given file content. */
  commitAdoption(fileContent: string, contentHash: string): void {
    this.generation++;
    this.dirty = false;
    this.lastMarkdown = fileContent;
    this.lastHash = contentHash;
    this.saved = { source: fileContent };
  }

  /** Ship an editor update. The snapshot is taken lazily so a burst of
   * updates costs one `doc.toJSON()` per serialize round, not per edit. */
  pushUpdate(getSnapshot: () => JSONContent): void {
    if (this.closed) return;
    this.getSnapshot = getSnapshot;
    if (this.saving) {
      this.dirty = true;
      return;
    }
    void this.runSaveLoop();
  }

  close(): void {
    this.closed = true;
    this.dirty = false;
    this.getSnapshot = null;
    this.flushPendingEdits = null;
    // Deliberately no generation bump, and the writer stays while a save is
    // in flight: tab close flushes the debounce window right before this,
    // and those edits are real — a bump would trip the generation-drop
    // guard and discard the last ~500ms of typing (MET-71 #3). The save
    // loop releases the writer once the final write lands.
    if (!this.saving) {
      this.writer = null;
    }
  }

  private async runSaveLoop(): Promise<void> {
    this.saving = true;
    try {
      do {
        this.dirty = false;
        const generation = this.generation;
        const snapshot = this.getSnapshot;
        if (!snapshot) return;
        const { markdown, hash, saved } = await serializeDoc(snapshot(), this.saved);
        // Document replaced (adoption) mid-serialize: drop the stale result;
        // the loop re-runs if post-adoption edits arrived.
        if (generation !== this.generation) continue;

        this.lastMarkdown = markdown;
        this.lastHash = hash;
        this.saved = saved;
        await this.writer?.(markdown, hash, this.target);
      } while (this.dirty);
    } catch (error) {
      console.error(`Autosave failed for ${this.path}:`, error);
    } finally {
      this.saving = false;
      if (this.closed) {
        this.writer = null;
      } else if (this.dirty) {
        // An edit that landed during the error path must not go unsaved.
        void this.runSaveLoop();
      }
      if (!this.dirty) {
        this.resolveCleanWaiters();
      }
    }
  }
}

const documentSyncs = new Map<string, DocumentSync>();

export function getDocumentSync(path: string): DocumentSync {
  let sync = documentSyncs.get(path);
  if (!sync) {
    sync = new DocumentSync(path);
    documentSyncs.set(path, sync);
  }
  return sync;
}

/** Push any edits still in the autosave debounce window into the pipeline.
 * Must run while the editor is still alive — the snapshot reads its state. */
export function flushDocumentSync(path: string): void {
  documentSyncs.get(path)?.flushPendingEdits?.();
}


/** The file at `path` moved to `target` under its open editor: saves still
 *  in its pipeline land at `target`, never resurrecting `path`. */
export function retargetDocumentSync(path: string, target: string): void {
  const sync = documentSyncs.get(path);
  if (sync) sync.target = target;
}

/** Resolves once the path's save pipeline is drained (immediately when no
 * sync exists). Capture BEFORE disposing the editor — see whenClean. */
export function whenDocumentSyncClean(path: string): Promise<void> {
  return documentSyncs.get(path)?.whenClean() ?? Promise.resolve();
}

/** Closed syncs whose last save is still landing, until it lands. */
const landingSaves = new Map<string, Promise<void>>();

/** Called when an editor is disposed (tab closed / workspace switch). */
export function closeDocumentSync(path: string): void {
  const sync = documentSyncs.get(path);
  sync?.close();
  documentSyncs.delete(path);
  parsedDocuments.delete(path);
  if (!sync?.isDirty()) return;
  const landing = sync.whenClean().finally(() => {
    if (landingSaves.get(path) === landing) landingSaves.delete(path);
  });
  landingSaves.set(path, landing);
}

/** A closed editor's last save is still on its way to disk. */
export function isSaveLanding(path: string): boolean {
  return landingSaves.has(path);
}

/**
 * Load-path parse: markdown → doc JSON through the worker, cached per path
 * so a component can `use()` it during render (stable promise identity
 * across re-renders). Re-parses if the content changes before the editor
 * mounts; once an editor exists the adoption path takes over and this cache
 * is no longer consulted.
 */
const parsedDocuments = new Map<
  string,
  { content: string; promise: Promise<JSONContent> }
>();

export function openDocument(
  path: string,
  fileContent: string,
  contentHash?: string,
): Promise<JSONContent> {
  const cached = parsedDocuments.get(path);
  if (cached && cached.content === fileContent) return cached.promise;

  const promise = parseMarkdown(fileContent).then((doc) => {
    getDocumentSync(path).ensureBaseline(fileContent, contentHash);
    return doc;
  });
  parsedDocuments.set(path, { content: fileContent, promise });
  return promise;
}
