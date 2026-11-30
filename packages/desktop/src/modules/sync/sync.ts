/**
 * Sync — `core.workspace(ws).sync`: a workspace kept in step with its
 * checked-out branch on the branch's remote (MET-266).
 *
 * Sync is a property of the project: `.notefig/config.json`'s
 * `sync.enabled`, committed, so everyone who clones a synced project is
 * asked to sync it too. Each clone answers for itself in
 * `.git/notefig-sync.json`: `on`, or not (a local copy). It's inside the
 * gitdir because nothing there travels with a clone or a push, so a
 * repository can't answer for the person who opens it. Turning it off for
 * everyone commits `enabled: false`; every device stops when that reaches
 * it.
 *
 * A workspace whose project doesn't sync costs two small file reads at
 * open: no git, no worker, no engine. The engine (`sync-engine.ts`) loads
 * when sync starts, and its git work runs in `core.gitWorker`.
 */
import { defineModule, type Hooks } from "@notefig/core";
import { GitError, isHttpsRemote, isSshRemote, remoteHost, remoteLabel, type GitService } from "@notefig/git";
import type { FileSystemSurface, PlatformUiSurface } from "@/adapters/platform-adapter.interface";
import { platformModule } from "@/core/services";
import { flushDocumentSync, whenDocumentSyncClean } from "@/utils/markdown-conversion";
import { documentsModule, type DocumentsApi } from "@/modules/documents";
import { editorsModule, type EditorsApi } from "@/modules/editors";
import { filesModule, type WorkspaceFiles } from "@/modules/files";
import { sshProblemOf } from "@/modules/git-remote";
import { gitWorkerModule, type GitWorker } from "@/modules/git-worker";
import { projectSettingsModule, type ProjectSettingsApi } from "@/modules/project-settings";
import { appDirExcludeModule, type GitExcludes } from "@/modules/app-dir-exclude";
import { APP_DIR_NAME, PROJECT_CONFIG_REL_PATH, USER_REPO_EXCLUDE_LINES } from "@/utils/app-dir";
import { path as pathutil } from "@/utils/path";
import { getFileName } from "@/utils/fs";
import { captureError } from "@/telemetry/telemetry";
import {
  INITIAL_SYNC_STATE,
  sameRemote,
  transition,
  type SyncEvent,
  type SyncRemote,
  type SyncState,
} from "./sync-machine";
import type { SyncEngine } from "./sync-engine";

declare module "@notefig/core" {
  interface CoreHookMap {
    /** Remote changes reached the worktree (absolute `paths`). */
    "sync:remote-applied": { workspacePath: string; commit: string; paths: string[] };
  }
  interface WorkspaceModules {
    sync: WorkspaceSync;
  }
}

/** One workspace's sync, as the rest of the app sees it. */
export interface WorkspaceSync {
  readonly workspacePath: string;
  /** The current snapshot; replaced on every change. */
  state(): SyncState;
  /** Called after every change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Read the repo's remote and branch into `state().remote` (or say why
   *  sync can't run here), for a project that doesn't sync yet. */
  inspect(): Promise<void>;
  /** Check push access, then sync this device — and the project, for
   *  everyone, if it didn't sync yet. Rejects with what to fix. */
  turnOn(): Promise<void>;
  /** For an `unpublished` folder: check that `url` is an empty repository
   *  this device can push to, and say what publishing would send. Nothing
   *  in the folder changes. Rejects with what to fix. */
  previewPublish(url: string): Promise<PublishPreview>;
  /** Push this folder (its branch, or a first commit of what's in it) to
   *  the empty repository at `url`, then sync it, for everyone who clones
   *  it. Rejects with what to fix. */
  publish(url: string): Promise<void>;
  /** Not on this device: a local copy. */
  decline(): Promise<void>;
  /** Commit `sync.enabled: false` and push it; every device stops. */
  turnOffForEveryone(): Promise<void>;
  /** Carry on from a stop (new credential, try again, or go after the
   *  offline-return question). */
  resume(): void;
  /** Leave a `diverged` stop (the branch was rewritten): take its
   *  version, keeping ours on this device. */
  takeRemote(): void;
  /** Clear the flags on text a merge replaced. */
  dismissOverwritten(): void;
  /** Before an agent writes `path` (`write` gets the file as it is now):
   *  claim the units it changes while shared, or say why it may not, in a
   *  sentence for the agent. Null: go ahead. */
  claimWrite(path: string, write: (current: string) => string): Promise<string | null>;
  syncNow(): Promise<void>;
  /** Resolves once the open-time read is done and the engine started. */
  whenReady(): Promise<void>;
  dispose(): Promise<void>;
}

export interface WorkspaceSyncDeps {
  workspacePath: string;
  fs: Pick<
    FileSystemSurface,
    | "readFiles"
    | "writeFiles"
    | "deleteFiles"
    | "exists"
    | "readDirectory"
    | "getMetadata"
    | "readBinaryFiles"
    | "writeBinaryFiles"
    | "deleteDirectories"
  >;
  hooks: Hooks;
  gitWorker: GitWorker;
  /** The platform can sync (desktop). */
  supported: boolean;
  documents: Pick<DocumentsApi, "write" | "read" | "hasUnsavedEdits">;
  editors: Pick<EditorsApi, "markdownEditor" | "paths">;
  files: Pick<WorkspaceFiles, "recordDiskChanges">;
  projectSettings: Pick<ProjectSettingsApi, "read" | "update">;
  /** While an engine runs, the app's quit waits for its goodbye. */
  onQuit: PlatformUiSurface["onQuit"];
  /** Writes to the repo's `info/exclude`, in turn with the app dir's. */
  excludes: Pick<GitExcludes, "refresh" | "setBlock">;
  /** Test seam: the engine's timers and window blur. */
  engine?: { setTimer?: (run: () => void, ms: number) => () => void; onBlur?: (l: () => void) => () => void };
}

/** What publishing a folder would send. */
export interface PublishPreview {
  /** Files in the first push. */
  files: number;
  /** Top-level files and folders here that stay out, sorted. */
  excluded: string[];
  branch: string;
  /** The branch's commits, all pushed with it: whatever they held goes
   *  too, even a file deleted or left out since. 0 for a folder that
   *  isn't a repository yet. */
  commits: number;
}

/** `.git/notefig-sync.json`: this clone's answer. */
interface SyncDevice {
  deviceId: string;
  on: boolean;
  lastSyncedAt?: number;
  /** Files whose unsaved edits held a remote change back, and the blob
   *  their edits started from: merged once the edits land. */
  held?: Record<string, string>;
}

/** Kept out of every synced project, on top of its `.gitignore`: agent
 *  and editor folders, and OS litter. */
export const BUILT_IN_EXCLUDES = [
  ".claude/",
  ".codex/",
  ".gemini/",
  ".cursor/",
  ".windsurf/",
  ".continue/",
  ".aider*",
  ".vscode/",
  ".idea/",
  ".DS_Store",
];

const FALLBACK_AUTHOR = { name: "Notefig", email: "notefig@users.noreply.notefig.com" };

/** A sentence for an access check that failed. */
function accessMessage(error: unknown, remote: SyncRemote): string {
  const where = remoteLabel(remote.url);
  const code = error instanceof GitError ? error.code : null;
  const sshProblem = code && isSshRemote(remote.url) ? sshProblemOf(code, remote.url) : undefined;
  if (sshProblem) return sshProblem;
  if (code === "AuthRequired") return `No credentials can push to ${where}. Paste a token with write access.`;
  if (code === "AuthFailed") return `These credentials can't push to ${where}. Use a token with write access to its contents.`;
  if (code === "RepoNotFound") return `${where} wasn't found, or these credentials can't see it.`;
  if (code === "Network") return `Couldn't reach ${remoteHost(remote.url)}. Check the connection and try again.`;
  return error instanceof Error ? error.message : String(error);
}

/** Why there's no remote to sync with, and whether publishing to one
 *  would give it one. */
interface NoRemote {
  reason: string;
  publishable: boolean;
}

const noRemote = (reason: string): NoRemote => ({ reason, publishable: false });

/** The branch a folder that isn't a repository yet is published on. */
const DEFAULT_BRANCH = "main";

/** What a first push of the folder would hold: its commits' files when it
 *  has any, what's waiting to be committed, and the project's config,
 *  which publishing writes. */
async function filesToPublish(git: GitService, committed: boolean): Promise<Set<string>> {
  const [status, tracked] = await Promise.all([git.status(), committed ? git.listFiles().catch(() => []) : []]);
  return new Set([...tracked, ...status.untracked, ...status.staged.map((change) => change.path), PROJECT_CONFIG_REL_PATH]);
}

/** The top-level names in a folder that nothing in `files` is under. */
function leftOut(names: string[], files: Set<string>): string[] {
  const kept = new Set([...files].map((file) => file.split("/")[0]));
  return names.filter((name) => name !== ".git" && !kept.has(name)).sort();
}

export function createWorkspaceSync(deps: WorkspaceSyncDeps): WorkspaceSync {
  const root = pathutil.normalize(deps.workspacePath);
  const gitDir = pathutil.join(root, ".git");
  const devicePath = pathutil.join(gitDir, "notefig-sync.json");
  const listeners = new Set<() => void>();
  let state = INITIAL_SYNC_STATE;
  let device: SyncDevice | null = null;
  let git: GitService | null = null;
  let engine: SyncEngine | null = null;
  let releaseQuit: (() => void) | null = null;
  /** The start or stop in flight; the next waits for it. */
  let chain: Promise<void> = Promise.resolve();
  /** Sync was just turned on here: the first commit takes everything. */
  let fullScan = false;
  /** A publish is setting the project up: its settings write isn't a
   *  change to act on. */
  let publishing = false;
  let disposed = false;

  const dispatch = (event: SyncEvent) => {
    const next = transition(state, event);
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const serial = (step: () => Promise<void>) => (chain = chain.then(step, step));
  const service = () => (git ??= deps.gitWorker.create({ repoPath: root, gitDir }));

  const readDevice = async (): Promise<SyncDevice | null> => {
    const [file] = (await deps.fs.readFiles([devicePath])).succeeded;
    try {
      const parsed = file ? (JSON.parse(file.content) as Partial<SyncDevice>) : null;
      return typeof parsed?.deviceId === "string" ? { on: parsed.on === true, ...parsed, deviceId: parsed.deviceId } : null;
    } catch {
      return null;
    }
  };
  const writeDevice = async (next: SyncDevice | null) => {
    device = next;
    if (!next) await deps.fs.deleteFiles([devicePath]);
    else await deps.fs.writeFiles([{ path: devicePath, content: `${JSON.stringify(next, null, 2)}\n` }]);
  };

  /** The checked-out branch and the remote branch it pulls from and
   *  pushes to (git's own upstream rules), or why there is none. Sync
   *  pulls and pushes one branch, so a branch whose pulls and pushes go to
   *  different places is left to git. */
  const readRemote = async (): Promise<SyncRemote | NoRemote> => {
    try {
      const git = service();
      const [pull, push] = await Promise.all([git.remoteTarget("pull"), git.remoteTarget("push")]);
      if ("problem" in pull) return { reason: pull.problem, publishable: pull.kind !== "detached" };
      if ("problem" in push) return { reason: push.problem, publishable: push.kind !== "detached" };
      if (pull.url !== push.url || pull.remoteRef !== push.remoteRef) {
        return noRemote(`${push.branch} pulls from one branch and pushes to another. Sync needs them to be the same branch.`);
      }
      if (!isHttpsRemote(push.url) && !isSshRemote(push.url)) return noRemote("Sync works with HTTPS and SSH remotes.");
      return { url: push.url, branch: push.branch };
    } catch {
      return noRemote("Couldn't read this repository.");
    }
  };

  /** Publishing goes only to an empty repository this device can push
   *  to; rejects with what to fix. */
  const checkEmptyRemote = async (remote: { url: string; credential: string }) => {
    if (!isHttpsRemote(remote.url) && !isSshRemote(remote.url)) {
      throw new Error("Enter an HTTPS or SSH address, like https://github.com/owner/repo.");
    }
    let refs;
    try {
      // The push advertisement answers only to someone who may push.
      refs = await service().listRemoteRefs(remote, ["refs/heads/"], { forPush: true });
    } catch (error) {
      throw new Error(accessMessage(error, { url: remote.url, branch: DEFAULT_BRANCH }));
    }
    if (refs.length > 0) throw new Error(`${remoteLabel(remote.url)} isn't empty. Publish to a new, empty repository.`);
  };

  const startEngine = async (remote: SyncRemote) => {
    if (engine || disposed || !device) return;
    const git = service();
    const [{ createSyncEngine }, { mergeMarkdownOffThread, fileUnitsOffThread, peerUnitsOffThread }, name, email] = await Promise.all([
      import("./sync-engine"),
      import("@/utils/markdown-conversion"),
      git.getConfig("user.name"),
      git.getConfig("user.email"),
    ]);
    if (disposed || state.setup !== "on") return;
    const started = createSyncEngine({
      root,
      git,
      // The repository whose git config applies when finding the credential.
      remote: { url: remote.url, credential: root },
      branch: remote.branch,
      author: name && email ? { name, email } : FALLBACK_AUTHOR,
      deviceId: device.deviceId,
      lastSyncedAt: device.lastSyncedAt ?? null,
      fullScan,
      hooks: deps.hooks,
      documents: deps.documents,
      editors: deps.editors,
      files: deps.files,
      fs: deps.fs,
      state: () => state,
      dispatch,
      recordSynced: async (at) => {
        if (device?.on) await writeDevice({ ...device, lastSyncedAt: at });
      },
      merge: mergeMarkdownOffThread,
      fileUnits: fileUnitsOffThread,
      peerUnits: peerUnitsOffThread,
      flushEdits: (path) => {
        flushDocumentSync(path);
        return whenDocumentSyncClean(path);
      },
      reportError: (error) => captureError(error, { boundary: "sync-merge" }),
      held: device.held ?? {},
      recordHeld: async (held) => {
        if (!device?.on) return;
        const { held: _, ...rest } = device;
        await writeDevice(Object.keys(held).length > 0 ? { ...rest, held } : rest);
      },
      // The engine syncs the branch it started on; the new one is read
      // again, with its own remote.
      branchChanged: () => void evaluate(),
      ...deps.engine,
    });
    engine = started;
    fullScan = false;
    // Pushes what's pending and deletes the presence ref, as a close does;
    // nothing starts again before the app exits. An edit still in an
    // editor's autosave is saved first, so it goes too.
    releaseQuit = deps.onQuit(async () => {
      disposed = true;
      const open = deps.editors.paths().filter((path) => path.startsWith(`${root}/`));
      for (const path of open) flushDocumentSync(path);
      await Promise.all(open.map(whenDocumentSyncClean));
      await stopEngine();
    });
    started.start();
  };

  const stopEngine = async () => {
    const running = engine;
    engine = null;
    releaseQuit?.();
    releaseQuit = null;
    await running?.stop();
  };

  /** For a project that syncs: this device's setup. */
  const answer = (remote: SyncRemote | NoRemote): Extract<SyncEvent, { type: "setup" }> => {
    if ("reason" in remote) return { type: "setup", setup: "unavailable", remote: null, reason: remote.reason };
    return { type: "setup", setup: !device ? "ask" : device.on ? "on" : "declined", remote };
  };

  /** Turned off for everyone: a later turn-on asks this device again. */
  const turnedOff = async () => {
    await stopEngine();
    if (device) await writeDevice(null);
    dispatch({ type: "setup", setup: "off", remote: state.remote });
  };

  const apply = async (next: Extract<SyncEvent, { type: "setup" }>, excludes: string[]) => {
    if (next.setup !== "on" || !sameRemote(next.remote, state.remote)) await stopEngine();
    dispatch(next);
    if (next.setup !== "on" || !next.remote) return;
    // The app dir (bar the config, which now exists) and the project's
    // excludes stay out of every commit. The `notefig` block is brought up
    // to date first so it doesn't hold the config back; this block keeps
    // the app dir's contents out on its own, should that refresh fail.
    // `.notefig/` outside a block, as older builds wrote it, would keep
    // the config out.
    await writeExcludes(gitDir, excludes);
    await startEngine(next.remote);
  };

  const writeExcludes = async (into: string, excludes: string[]) => {
    await deps.excludes.refresh(root);
    await deps.excludes.setBlock(
      into,
      "notefig sync",
      [...USER_REPO_EXCLUDE_LINES, ...BUILT_IN_EXCLUDES, ...excludes],
      [`${APP_DIR_NAME}/`],
    );
  };

  /** Read the project's and this device's answers, and act on them. */
  const evaluate = () =>
    serial(async () => {
      if (disposed) return;
      const settings = await deps.projectSettings.read(root);
      device ??= await readDevice();
      if (settings.sync?.enabled !== true) return turnedOff();
      await apply(answer(await readRemote()), settings.sync.exclude ?? []);
    }).catch((error: unknown) => {
      console.error(`[sync] ${root}:`, error);
      dispatch({ type: "failed", fault: "offline", detail: error instanceof Error ? error.message : String(error) });
    });

  const offSettings = deps.hooks.on("project-settings:changed", ({ workspacePath }) => {
    if (pathutil.normalize(workspacePath) === root && state.setup !== "unavailable" && !publishing) void evaluate();
  });

  // Open: a project that doesn't sync, or a folder that isn't a repo,
  // stops at two cheap reads.
  const ready = (async () => {
    if (!deps.supported) {
      dispatch({ type: "setup", setup: "unavailable", remote: null });
      return;
    }
    const [repo] = await deps.fs.exists([gitDir]);
    if (!repo?.exists) {
      dispatch({ type: "setup", setup: "unavailable", remote: null });
      return;
    }
    await evaluate();
  })();

  return {
    workspacePath: root,
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async inspect() {
      await ready;
      // A folder that isn't a repo stopped at open without reading git.
      if (state.setup !== "off" && !(state.setup === "unavailable" && deps.supported)) return;
      // A folder with no repository can be published as it is; starting a
      // git worker to learn that would keep one alive for the workspace.
      const [repo] = await deps.fs.exists([gitDir]);
      if (!repo?.exists) return dispatch({ type: "setup", setup: "unpublished", remote: null });
      const remote = await readRemote();
      if (!("reason" in remote)) dispatch({ type: "setup", setup: "off", remote });
      else if (remote.publishable) dispatch({ type: "setup", setup: "unpublished", remote: null });
      else dispatch({ type: "setup", setup: "unavailable", remote: null, reason: remote.reason });
    },
    async turnOn() {
      await ready;
      const remote = await readRemote();
      if ("reason" in remote) throw new Error(remote.reason);
      try {
        // The push advertisement answers only to someone who may push.
        await service().listRemoteRefs({ url: remote.url, credential: root }, [`refs/heads/${remote.branch}`], { forPush: true });
      } catch (error) {
        throw new Error(accessMessage(error, remote));
      }
      await serial(async () => {
        fullScan = true;
        await writeDevice({ ...device, deviceId: device?.deviceId ?? globalThis.crypto.randomUUID(), on: true });
      });
      const settings = await deps.projectSettings.read(root);
      // For everyone, if the project didn't sync yet: the first commit
      // carries it.
      if (settings.sync?.enabled !== true) await deps.projectSettings.update(root, { sync: { enabled: true } });
      await evaluate();
    },
    async previewPublish(url) {
      await ready;
      await checkEmptyRemote({ url: url.trim(), credential: root });
      const excludes = (await deps.projectSettings.read(root)).sync?.exclude ?? [];
      const [repo] = await deps.fs.exists([gitDir]);
      // A folder that isn't a repo yet is counted through a scratch repo in
      // the app dir, which is never synced, and removed after.
      const scratch = repo?.exists ? null : pathutil.join(root, APP_DIR_NAME, "publish-preview.git");
      const git = scratch ? deps.gitWorker.create({ repoPath: root, gitDir: scratch }) : service();
      try {
        if (scratch) await git.init({ defaultBranch: DEFAULT_BRANCH });
        await writeExcludes(scratch ?? gitDir, excludes);
        const [files, entries, branch, history] = await Promise.all([
          filesToPublish(git, !scratch),
          deps.fs.readDirectory(root),
          git.currentBranch(),
          scratch ? [] : git.log({ ref: "HEAD" }).catch(() => []),
        ]);
        const names = entries.ok ? entries.value.map((entry) => getFileName(entry.path)) : [];
        return { files: files.size, excluded: leftOut(names, files), branch: branch ?? DEFAULT_BRANCH, commits: history.length };
      } finally {
        if (scratch) {
          deps.gitWorker.dispose(scratch);
          await deps.fs.deleteDirectories([scratch], { recursive: true });
        }
      }
    },
    async publish(url) {
      await ready;
      const target = { url: url.trim(), credential: root };
      await checkEmptyRemote(target);
      publishing = true;
      try {
        await serial(async () => {
          const git = service();
          const [repo] = await deps.fs.exists([gitDir]);
          if (!repo?.exists) await git.init({ defaultBranch: DEFAULT_BRANCH });
          const branch = (await git.currentBranch()) ?? DEFAULT_BRANCH;
          // For everyone who clones it; the first commit carries it.
          const settings = await deps.projectSettings.read(root);
          if (settings.sync?.enabled !== true) await deps.projectSettings.update(root, { sync: { enabled: true } });
          await writeExcludes(gitDir, settings.sync?.exclude ?? []);
          const head = await git.listFiles().then(() => true, () => false);
          if (!head) {
            const [name, email] = await Promise.all([git.getConfig("user.name"), git.getConfig("user.email")]);
            const author = name && email ? { name, email } : FALLBACK_AUTHOR;
            await git.addAllAndCommit({ message: `notefig: ${author.name} published ${getFileName(root)}`, author });
          }
          await git.setConfig("remote.origin.url", target.url);
          await git.setConfig("remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
          await git.setConfig(`branch.${branch}.remote`, "origin");
          await git.setConfig(`branch.${branch}.merge`, `refs/heads/${branch}`);
          const pushTo = await git.remoteTarget("push");
          if ("problem" in pushTo) throw new Error(pushTo.problem);
          try {
            await git.pushBranch(target, pushTo);
          } catch (error) {
            throw new Error(accessMessage(error, { url: target.url, branch }));
          }
        });
      } finally {
        publishing = false;
      }
      await this.turnOn();
    },
    async decline() {
      await serial(() => writeDevice({ deviceId: device?.deviceId ?? globalThis.crypto.randomUUID(), on: false }));
      await evaluate();
    },
    async turnOffForEveryone() {
      // The save reaches the engine, which commits and pushes it as it
      // stops (`project-settings:changed` evaluates).
      await deps.projectSettings.update(root, { sync: { enabled: false } });
      await chain;
    },
    resume() {
      if (engine) void engine.resume();
      else {
        dispatch({ type: "resume" });
        void evaluate();
      }
    },
    takeRemote() {
      if (engine) void engine.takeRemote();
    },
    dismissOverwritten: () => dispatch({ type: "dismiss-overwritten" }),
    claimWrite: async (path, write) => (engine ? engine.claimWrite(pathutil.normalize(path), write) : null),
    syncNow: async () => {
      await chain;
      await engine?.syncNow();
    },
    async whenReady() {
      await ready;
      await chain;
    },
    async dispose() {
      disposed = true;
      offSettings();
      await ready.catch(() => {});
      await chain;
      await stopEngine();
      if (git) deps.gitWorker.dispose(gitDir);
      listeners.clear();
    },
  };
}

export const syncModule = defineModule({
  name: "sync",
  needs: [platformModule, documentsModule, editorsModule, projectSettingsModule, gitWorkerModule, appDirExcludeModule],
  workspace: {
    needs: [filesModule],
    create: (ctx) =>
      createWorkspaceSync({
        workspacePath: ctx.workspace.path,
        fs: ctx.use("platform").fs,
        hooks: ctx.hooks,
        gitWorker: ctx.use("gitWorker"),
        supported: ctx.use("platform").gitHttp.supported,
        documents: ctx.use("documents"),
        editors: ctx.use("editors"),
        files: ctx.useWorkspace("files"),
        projectSettings: ctx.use("projectSettings"),
        excludes: ctx.use("app-dir-exclude"),
        onQuit: ctx.use("platform").ui.onQuit,
      }),
    dispose: (sync) => sync.dispose(),
  },
});
