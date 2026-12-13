import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { FileSystemSurface } from "@/adapters/platform-adapter.interface";
import { handleMetadataFileSystemChange } from "@/modules/files/file-sync";
import { createWorkspaceFiles, type FileMove, type WorkspaceFiles } from "@/modules/files";
import { createHooks, type Hooks } from "@notefig/core";

// `files:moved`: one announcement per move, whoever made it, heard while
// the old path's row is still there (an open tab holds itself against the
// stale-tab pruning before anything can find its row gone).

const WS = "/ws-files-moved";
const fs = {
  getMetadata: vi.fn(async (paths: string[]) => ({
    succeeded: paths.map((path) => ({
      path,
      type: path.endsWith(".md") ? ("file" as const) : ("directory" as const),
      size: 1,
      modifiedAt: new Date(1_700_000_000_000),
      createdAt: new Date(1_700_000_000_000),
    })),
    failed: [],
  })),
  readDirectory: vi.fn(async () => ({ ok: true, value: [] })),
  readFiles: vi.fn(),
  writeFiles: vi.fn(),
  moveFile: vi.fn(async () => ({ ok: true, value: undefined })),
  moveDirectory: vi.fn(async () => ({ ok: true, value: undefined })),
  onFsEvent: () => () => {},
  startWatchingMetadata: async () => {},
  stopWatching: async () => {},
} as unknown as FileSystemSurface;

let files: WorkspaceFiles;
let hooks: Hooks;
/** Each announcement, with whether the old path still had its row then. */
let heard: { moves: FileMove[]; oldRowsThere: boolean[] }[];

const created = (path: string, isDirectory = false) =>
  handleMetadataFileSystemChange(files, fs, {
    watchId: "w",
    changes: [{ type: "created", path, isDirectory }],
  });

beforeEach(async () => {
  hooks = createHooks();
  files = createWorkspaceFiles({ workspacePath: WS, fs, queryClient: new QueryClient(), hooks });
  await files.collections.metadata.preload();
  heard = [];
  hooks.on("files:moved", ({ workspacePath, moves }) => {
    expect(workspacePath).toBe(WS);
    heard.push({
      moves,
      oldRowsThere: moves.map(({ from }) => files.collections.metadata.get(from) !== undefined),
    });
  });
});

afterEach(() => files.dispose());

describe("files:moved", () => {
  it("announces the app's move of a file before its rows are re-keyed", async () => {
    await created(`${WS}/untitled.md`);
    await files.file(`${WS}/untitled.md`).rename(`${WS}/plan.md`);
    expect(heard).toEqual([
      { moves: [{ from: `${WS}/untitled.md`, to: `${WS}/plan.md` }], oldRowsThere: [true] },
    ]);
    expect(files.collections.metadata.get(`${WS}/plan.md`)).toBeDefined();
  });

  it("announces a directory's move with every entry under it", async () => {
    await created(`${WS}/drafts`, true);
    await created(`${WS}/drafts/a.md`);
    await files.file(`${WS}/drafts`).rename(`${WS}/notes`);
    expect(heard).toHaveLength(1);
    expect(heard[0].moves).toEqual([
      { from: `${WS}/drafts`, to: `${WS}/notes` },
      { from: `${WS}/drafts/a.md`, to: `${WS}/notes/a.md` },
    ]);
    expect(heard[0].oldRowsThere).toEqual([true, true]);
  });

  it("announces a move the watcher saw, before its rows are re-keyed", async () => {
    await created(`${WS}/untitled.md`);
    await handleMetadataFileSystemChange(files, fs, {
      watchId: "w",
      changes: [
        { type: "renamed", path: `${WS}/plan.md`, oldPath: `${WS}/untitled.md`, isDirectory: false },
      ],
    });
    expect(heard).toEqual([
      { moves: [{ from: `${WS}/untitled.md`, to: `${WS}/plan.md` }], oldRowsThere: [true] },
    ]);
  });

  it("a move over a file it holds keeps the destination's row", async () => {
    await created(`${WS}/a.md`);
    await created(`${WS}/b.md`);
    await handleMetadataFileSystemChange(files, fs, {
      watchId: "w",
      changes: [{ type: "renamed", path: `${WS}/b.md`, oldPath: `${WS}/a.md`, isDirectory: false }],
    });
    expect(heard).toEqual([
      { moves: [{ from: `${WS}/a.md`, to: `${WS}/b.md` }], oldRowsThere: [true] },
    ]);
    expect(files.collections.metadata.get(`${WS}/a.md`)).toBeUndefined();
    expect(files.collections.metadata.get(`${WS}/b.md`)).toBeDefined();
  });

  it("announces no move into ignored space, or of a path it never tracked", async () => {
    await created(`${WS}/a.md`);
    await handleMetadataFileSystemChange(files, fs, {
      watchId: "w",
      changes: [
        { type: "renamed", path: `${WS}/node_modules/a.md`, oldPath: `${WS}/a.md`, isDirectory: false },
        { type: "renamed", path: `${WS}/b.md`, oldPath: `${WS}/node_modules/b.md`, isDirectory: false },
      ],
    });
    expect(heard).toEqual([]);
  });
});
