/**
 * `core.remoteClone`: bring a project down from its git remote into a new
 * folder, for "Open from remote" (MET-276). The clone runs in the git
 * worker with `@notefig/git`'s own transport (no system git), and the
 * credential is the one the remote's requests resolve in Rust: the user's
 * Git accounts, or their own tools'. Signing in isn't done here; a remote
 * that needs it rejects with `SignInNeeded`, pointing at Git accounts.
 *
 * A clone goes into a folder that doesn't exist yet, so a failed or
 * cancelled one is undone by removing that folder: nothing is left behind.
 * Opening it, and joining its sync, is the caller's next step.
 */
import { defineModule } from "@notefig/core";
import {
  GitError,
  isHttpsRemote,
  isSshRemote,
  remoteHost,
  remoteLabel,
  type GitCloneProgress,
  type GitRemoteBranches,
} from "@notefig/git";
import type { FileSystemSurface, PlatformUiSurface } from "@/adapters/platform-adapter.interface";
import { platformModule } from "@/core/services";
import { gitWorkerModule, type GitWorker } from "@/modules/git-worker";
import { sshProblemOf } from "@/modules/git-remote";
import { path as pathutil } from "@/utils/path";

declare module "@notefig/core" {
  interface CoreModules {
    remoteClone: RemoteClone;
  }
}

/** The folder under Documents that cloned projects go in by default. */
export const CLONES_FOLDER = "Notefig";
/** A repository the host reports as bigger than this (KiB) is cloned
 *  with its latest commit only: sync never needs the history. */
export const SHALLOW_ABOVE_KB = 50 * 1024;
const PROGRESS_POLL_MS = 150;

export interface CloneInput {
  url: string;
  branch: string;
  /** The new project folder: must not exist yet. */
  dest: string;
  /** Clone the latest commit only. */
  shallow?: boolean;
}

/** One clone in flight. */
export interface CloneJob {
  /** Null before the worker reports anything. */
  progress(): GitCloneProgress | null;
  /** Called on each progress change; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Stop it; `done` then rejects with `CloneCancelled`. */
  cancel(): void;
  /** Resolves when the project is checked out at `dest`; rejects with a
   *  sentence for the user, once the folder is removed again. */
  readonly done: Promise<void>;
}

export class CloneCancelled extends Error {
  override name = "CloneCancelled";
  constructor() {
    super("The clone was cancelled.");
  }
}

/** The remote needs a sign-in it didn't get: the user signs in under
 *  Settings → Git accounts, then tries again. */
export class SignInNeeded extends Error {
  override name = "SignInNeeded";
}

export interface RemoteClone {
  /** The platform can clone (desktop). Elsewhere nothing offers it. */
  readonly available: boolean;
  /** Whether the "Open from remote" dialog is open: every way in (the
   *  add-workspace menu, the command palette) calls `open()`, and the one
   *  dialog, mounted in App, follows it. */
  isOpen(): boolean;
  subscribe(listener: () => void): () => void;
  open(): void;
  close(): void;
  /** Where projects are cloned to unless the user picks a folder:
   *  `<Documents>/Notefig`; null where there's no Documents folder. */
  defaultParent(): Promise<string | null>;
  /** The remote's branches, signing in as a clone into `dest` would.
   *  Rejects with a sentence for the user. */
  branches(url: string, dest: string): Promise<GitRemoteBranches>;
  /** Why `dest` can't take a clone (it exists); null when it can. */
  checkDest(dest: string): Promise<string | null>;
  start(input: CloneInput): CloneJob;
}

/** The folder name a clone of `url` gets: the repository's own name. */
export function repoNameOf(url: string): string {
  const name = remoteLabel(url).split("/").pop() ?? "";
  return name.replace(/\.git$/, "") || "project";
}

/** The refusals that a sign-in fixes, and what each means for `url`. */
const SIGN_IN_PROBLEMS: Partial<Record<string, (url: string) => string>> = {
  AuthRequired: (url) => `Sign in to ${remoteHost(url)} to read ${remoteLabel(url)}.`,
  AuthFailed: (url) => `Your sign-in for ${remoteHost(url)} can't read ${remoteLabel(url)}.`,
};

/** What each other refusal means for reading `url`. */
const ACCESS_PROBLEMS: Partial<Record<string, (url: string) => string>> = {
  RepoNotFound: (url) => `${remoteLabel(url)} wasn't found, or your sign-in can't see it.`,
  Network: (url) => `Couldn't reach ${remoteHost(url)}. Check the connection and try again.`,
  Throttled: (url) => `${remoteHost(url)} is rate limiting requests. Try again in a minute.`,
};

/** A sentence for a remote that couldn't be read or cloned. */
function accessError(error: unknown, url: string): Error {
  if (!(error instanceof GitError)) return error instanceof Error ? error : new Error(String(error));
  if (error.code === "Cancelled") return new CloneCancelled();
  const ssh = isSshRemote(url) ? sshProblemOf(error.code, url) : undefined;
  if (ssh) return new Error(ssh);
  const signIn = SIGN_IN_PROBLEMS[error.code]?.(url);
  if (signIn) return new SignInNeeded(signIn);
  const problem = ACCESS_PROBLEMS[error.code]?.(url);
  return problem ? new Error(problem) : error;
}

export interface RemoteCloneDeps {
  /** The platform has git's transport (`platform.gitHttp.supported`),
   *  read when asked: registering reads nothing. */
  supported: () => boolean;
  gitWorker: GitWorker;
  fs: Pick<FileSystemSurface, "exists" | "createDirectories" | "deleteDirectories">;
  ui: Pick<PlatformUiSurface, "documentsDir">;
  /** Test seam: how often progress is read from the worker. */
  pollMs?: number;
}

export function createRemoteClone(deps: RemoteCloneDeps): RemoteClone {
  const repoOf = (dest: string) => {
    const root = pathutil.normalize(dest);
    return { repoPath: root, gitDir: pathutil.join(root, ".git") };
  };
  // The repository whose git config applies when finding the credential:
  // the clone's own, as sync's requests will use once it's open.
  const remoteOf = (url: string, dest: string) => ({ url: url.trim(), credential: pathutil.normalize(dest) });
  const validate = (url: string) => {
    if (!isHttpsRemote(url.trim()) && !isSshRemote(url.trim())) {
      throw new Error("Enter an HTTPS or SSH address, like https://github.com/owner/repo.");
    }
  };

  const checkDest = async (dest: string) => {
    const [found] = await deps.fs.exists([pathutil.normalize(dest)]);
    return found?.exists ? `${pathutil.normalize(dest)} already exists. Pick another folder.` : null;
  };

  let open = false;
  const dialogListeners = new Set<() => void>();
  const setOpen = (next: boolean) => {
    if (open === next || (next && !deps.supported())) return;
    open = next;
    for (const listener of [...dialogListeners]) listener();
  };

  return {
    get available() {
      return deps.supported();
    },
    isOpen: () => open,
    subscribe(listener) {
      dialogListeners.add(listener);
      return () => void dialogListeners.delete(listener);
    },
    open: () => setOpen(true),
    close: () => setOpen(false),

    async defaultParent() {
      const documents = await deps.ui.documentsDir();
      return documents ? pathutil.join(pathutil.normalize(documents), CLONES_FOLDER) : null;
    },

    async branches(url, dest) {
      validate(url);
      const repo = repoOf(dest);
      try {
        return await deps.gitWorker.create(repo).remoteBranches(remoteOf(url, dest));
      } catch (error) {
        throw accessError(error, url);
      } finally {
        deps.gitWorker.dispose(repo.gitDir);
      }
    },

    checkDest,

    start(input) {
      const repo = repoOf(input.dest);
      const git = deps.gitWorker.create(repo);
      const listeners = new Set<() => void>();
      let progress: GitCloneProgress | null = null;
      let cancelled = false;
      let created = false;

      const run = async () => {
        validate(input.url);
        const taken = await checkDest(repo.repoPath);
        if (taken) throw new Error(taken);
        // Made here and only here: a folder that appeared since the check
        // fails this, so cleaning up never removes someone else's files.
        const made = await deps.fs.createDirectories([repo.repoPath], { exclusive: true });
        const failure = made.failed[0];
        if (failure?.type === "already_exists") throw new Error((await checkDest(repo.repoPath)) ?? failure.message);
        if (failure) throw new Error(`Couldn't create ${repo.repoPath}: ${failure.message}`);
        created = true;
        if (cancelled) throw new CloneCancelled();
        const poll = setInterval(() => {
          void git.cloneProgress().then((next) => {
            if (!next || (next.phase === progress?.phase && next.loaded === progress.loaded)) return;
            progress = next;
            for (const listener of [...listeners]) listener();
          }, () => {});
        }, deps.pollMs ?? PROGRESS_POLL_MS);
        try {
          await git.clone({ remote: remoteOf(input.url, input.dest), branch: input.branch, depth: input.shallow ? 1 : undefined });
        } finally {
          clearInterval(poll);
        }
        if (cancelled) throw new CloneCancelled();
      };

      const done = run().then(
        () => deps.gitWorker.dispose(repo.gitDir),
        async (error: unknown) => {
          deps.gitWorker.dispose(repo.gitDir);
          if (created) await deps.fs.deleteDirectories([repo.repoPath], { recursive: true });
          throw cancelled ? new CloneCancelled() : accessError(error, input.url);
        },
      );
      return {
        progress: () => progress,
        subscribe(listener) {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        cancel() {
          cancelled = true;
          void git.cancelClone().catch(() => {});
        },
        done,
      };
    },
  };
}

export const remoteCloneModule = defineModule({
  name: "remoteClone",
  needs: [platformModule, gitWorkerModule],
  register: (ctx) =>
    createRemoteClone({
      supported: () => ctx.use("platform").gitHttp.supported,
      gitWorker: ctx.use("gitWorker"),
      fs: ctx.use("platform").fs,
      ui: ctx.use("platform").ui,
    }),
});
