/**
 * Recent documents — the files the user has had in front of them, across
 * every open workspace, for the sidebar's Everything view.
 *
 * Persisted (a local-only collection over the `db` surface, like the open
 * workspaces): a row per path, touched whenever a file tab becomes the
 * active one, so the list survives a relaunch. Writes wait for hydration
 * (see kv-store's `upsert` for why a pre-hydration write is silently lost)
 * and happen on tab activation only — never on a keystroke — which keeps
 * them clear of the editor's typing path. Read-side, a row only counts
 * while its workspace is open and the file still exists there: rows of a
 * closed workspace stay stored and come back when it is reopened; the list
 * is a view over the open set, never a way back into a closed workspace.
 */
import { createCollection } from "@tanstack/react-db";
import {
  persistedCollectionOptions,
  type PersistedCollectionPersistence,
} from "@tanstack/db-sqlite-persistence-core";
import { defineModule } from "@notefig/core";
import { isScratchpadPath } from "@/modules/scratchpads";
import { type OpenWorkspaceRow } from "@/modules/workspaces";
import { workspaceKey } from "@/utils/path";
import { workspacesModule } from "@/modules/workspaces";
import type { FileMove } from "@/modules/files";
import { platformModule } from "@/core/services";

export const RECENT_DOCUMENTS_COLLECTION_ID = "recent-documents";
/** Rows kept in storage across every workspace; the panel shows fewer. */
export const MAX_RECENT_DOCUMENTS = 100;

export interface RecentDocumentRow {
  /** Absolute path — the row id. */
  path: string;
  /** workspaceKey(workspace) at touch time, for the open-set join. */
  workspaceKey: string;
  lastOpenedAt: number;
}

export interface RecentDocument {
  path: string;
  workspacePath: string;
  lastOpenedAt: number;
  isScratchpad: boolean;
}

function createRecentDocumentsCollection(
  persistence: PersistedCollectionPersistence,
) {
  return createCollection(
    persistedCollectionOptions<RecentDocumentRow, string>({
      id: RECENT_DOCUMENTS_COLLECTION_ID,
      getKey: (row) => row.path,
      persistence,
    }),
  );
}

/** `core.recentDocuments`. */
export interface RecentDocumentsApi {
  readonly collection: ReturnType<typeof createRecentDocumentsCollection>;
  /**
   * Record `path` as the document most recently in front of the user. A
   * path outside every open workspace is not a document of ours and is
   * ignored. Resolves once the row is durable.
   */
  touch(path: string, now?: number): Promise<void>;
  /** Documents moved: each keeps its place in the list, at its new path.
   *  Resolves once the rows are durable. */
  move(moves: readonly FileMove[]): Promise<void>;
}

export function createRecentDocuments({
  persistence,
  workspaceOf,
}: {
  persistence: PersistedCollectionPersistence;
  /** The open workspace containing a path (`workspaceRegistry.workspaceOf`). */
  workspaceOf: (absolutePath: string) => string | null;
}): RecentDocumentsApi {
  const recent = createRecentDocumentsCollection(persistence);

  /** Keep storage bounded: drop the oldest rows past the cap. */
  const prune = async () => {
    const rows = [...recent.values()].sort(
      (a, b) => a.lastOpenedAt - b.lastOpenedAt,
    );
    const excess = rows.length - MAX_RECENT_DOCUMENTS;
    if (excess <= 0) return;
    await recent.delete(rows.slice(0, excess).map((row) => row.path))
      .isPersisted.promise;
  };

  return {
    collection: recent,
    async touch(path, now = Date.now()) {
      const workspacePath = workspaceOf(path);
      if (workspacePath === null) return;
      await recent.preload();
      const row: RecentDocumentRow = {
        path,
        workspaceKey: workspaceKey(workspacePath),
        lastOpenedAt: now,
      };
      const tx = recent.get(path)
        ? recent.update(path, (draft) => {
            draft.lastOpenedAt = now;
            draft.workspaceKey = row.workspaceKey;
          })
        : recent.insert(row);
      await tx.isPersisted.promise;
      await prune();
    },
    async move(moves) {
      await recent.preload();
      const moved = moves.filter(({ from }) => recent.get(from));
      if (moved.length === 0) return;
      // A path already listed (moved over another listed file) keeps its row.
      const rows = moved
        .filter(({ to }) => !recent.get(to))
        .map(({ from, to }) => ({ ...recent.get(from)!, path: to }));
      const writes = [recent.delete(moved.map(({ from }) => from))];
      if (rows.length > 0) writes.push(recent.insert(rows));
      await Promise.all(writes.map((write) => write.isPersisted.promise));
    },
  };
}

declare module "@notefig/core" {
  interface CoreModules {
    recentDocuments: RecentDocumentsApi;
  }
}

export const recentDocumentsModule = defineModule({
  name: "recentDocuments",
  needs: [platformModule, workspacesModule],
  register: (ctx) => {
    const registry = ctx.use("workspaceRegistry");
    return createRecentDocuments({
      persistence: ctx.use("platform").db.get(),
      workspaceOf: (path) => registry.workspaceOf(path),
    });
  },
  boot: (recent, ctx) =>
    ctx.hooks.on("files:moved", ({ moves }) => {
      void recent.move(moves).catch((error) => {
        console.error("Failed to move a recent document with its file:", error);
      });
    }),
});

/**
 * The stored rows joined to the open set, newest first, capped at `limit`
 * — pure, so the ordering and the "open workspace, existing file" rule are
 * testable without React. `exists` is the file-listing check.
 */
export function deriveRecentDocuments(
  rows: RecentDocumentRow[],
  openWorkspaces: Pick<OpenWorkspaceRow, "key" | "path">[],
  exists: (workspacePath: string, path: string) => boolean,
  limit: number,
): RecentDocument[] {
  const pathByKey = new Map(openWorkspaces.map((row) => [row.key, row.path]));
  const documents: RecentDocument[] = [];
  for (const row of [...rows].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)) {
    const workspacePath = pathByKey.get(row.workspaceKey);
    if (workspacePath === undefined) continue;
    if (!exists(workspacePath, row.path)) continue;
    documents.push({
      path: row.path,
      workspacePath,
      lastOpenedAt: row.lastOpenedAt,
      isScratchpad: isScratchpadPath(workspacePath, row.path),
    });
    if (documents.length === limit) break;
  }
  return documents;
}
