import type {
  add as igAdd,
  branch as igBranch,
  checkout as igCheckout,
  commit as igCommit,
  init as igInit,
  listBranches as igListBranches,
  log as igLog,
  merge as igMerge,
  MergeDriverCallback,
  MergeResult,
  remove as igRemove,
  resetIndex as igResetIndex,
} from "isomorphic-git";

/**
 * The repo a service instance operates on, bound once at construction — a
 * worktree plus an explicit gitdir, never inferred from each other. A
 * workspace can hold two repos over one worktree (the user's `<ws>/.git`
 * and the app's `<ws>/.notefig/.git`); an inferred or per-call gitdir let
 * callers silently operate on the wrong repo.
 */
export interface GitRepoRef {
  /** Worktree root (isomorphic-git's `dir`). */
  repoPath: string;
  /** Git directory (isomorphic-git's `gitdir`). */
  gitDir: string;
}

type GitOpInput<T> = Omit<T, "fs" | "dir" | "gitdir">;

type AddParams = Parameters<typeof igAdd>[0];
type BranchParams = Parameters<typeof igBranch>[0];
type CheckoutParams = Parameters<typeof igCheckout>[0];
type CommitParams = Parameters<typeof igCommit>[0];
type InitParams = Parameters<typeof igInit>[0];
type ListBranchesParams = Parameters<typeof igListBranches>[0];
type LogParams = Parameters<typeof igLog>[0];
type MergeParams = Parameters<typeof igMerge>[0];
type RemoveParams = Parameters<typeof igRemove>[0];
type ResetIndexParams = Parameters<typeof igResetIndex>[0];

export type GitChangeType =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "typechange";

export type GitErrorCode =
  | "AuthRequired"
  | "AuthFailed"
  | "NotFastForward"
  | "MergeRequired"
  | "LockUnavailable"
  | "RepoNotFound"
  | "UnsupportedOperation"
  | "CorruptRepository"
  | "InvalidInput"
  /** HTTP 429. */
  | "Throttled"
  /** No response from the remote (the http client rejected). */
  | "Network"
  | "HostUnverified"
  /** Any other status, or a reply that isn't the git protocol. */
  | "RemoteError"
  /** The remote refused a ref update (its reason is in the message). */
  | "PushRejected"
  /** The remote ref isn't at the oid a push expected. */
  | "RefConflict"
  /** A pull stopped before changing anything (the message says why). */
  | "PullRefused"
  /** `cancelClone` stopped a clone. */
  | "Cancelled";

export class GitError extends Error {
  readonly code: GitErrorCode;
  readonly cause?: unknown;

  constructor(code: GitErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = "GitError";
    this.code = code;
    this.cause = cause;
  }
}

export interface GitFileChange {
  path: string;
  type: GitChangeType;
  oldPath?: string;
}

export type GitHostStatResult =
  | {
      exists: false;
      isFile: false;
      isDir: false;
    }
  | {
      exists: true;
      isFile: boolean;
      isDir: boolean;
      size: number;
      mode: number;
      mtimeMs: number;
    };

export type GitHostLStatResult =
  | {
      exists: false;
      isFile: false;
      isDir: false;
      isSymbolicLink: false;
    }
  | {
      exists: true;
      isFile: boolean;
      isDir: boolean;
      isSymbolicLink: boolean;
      size: number;
      mode: number;
      mtimeMs: number;
    };

export interface GitHostDirEntry {
  name: string;
  isFile: boolean;
  isDir: boolean;
  isSymbolicLink: boolean;
}

export interface RepoStatus {
  repoPath: string;
  currentBranch: string;
  staged: GitFileChange[];
  unstaged: GitFileChange[];
  untracked: string[];
  conflicts: string[];
  ahead?: number;
  behind?: number;
}

export interface GitStorageHost {
  readFile(path: string): Promise<Uint8Array>;
  /** Bytes `[start, end)` of a file, cut short at its end. Packfiles are
   *  read this way, an object at a time, never whole. */
  readFileRange(path: string, start: number, end: number): Promise<Uint8Array>;
  writeFileAtomic(path: string, data: Uint8Array): Promise<void>;
  renameAtomic(from: string, to: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  stat(path: string): Promise<GitHostStatResult>;
  lstat(path: string): Promise<GitHostLStatResult>;
  readDir(path: string): Promise<GitHostDirEntry[]>;
  createDir(path: string): Promise<void>;
  removeDir(path: string): Promise<void>;
  readLink(path: string): Promise<string>;
  createSymlink(target: string, path: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  lock(name: string): Promise<void>;
  unlock(name: string): Promise<void>;
}

export interface GitStatusInput {
  /** Repo-relative, `/`-separated paths or folders; omitted, the whole tree. */
  filepaths?: string[];
}

export type GitAddInput = GitOpInput<AddParams>;
export type GitInitInput = GitOpInput<InitParams>;
export type GitUnstageInput = GitOpInput<ResetIndexParams>;
export type GitRemoveInput = GitOpInput<RemoveParams>;
export type GitCommitInput = GitOpInput<CommitParams>;
export type GitAddAllAndCommitInput = {
  message?: string;
  author: NonNullable<CommitParams["author"]>;
  committer?: CommitParams["committer"];
};
export type GitRevertCommitInput = {
  oid: string;
  author: NonNullable<CommitParams["author"]>;
  committer?: CommitParams["committer"];
  message?: string;
};
export type GitListBranchesInput = GitOpInput<ListBranchesParams>;
export type GitCreateBranchInput = GitOpInput<BranchParams>;
export type GitSwitchBranchInput = GitOpInput<
  Pick<CheckoutParams, "ref" | "force" | "track" | "remote">
>;
export type GitCheckoutPathsInput = GitOpInput<
  Pick<
    CheckoutParams,
    "ref" | "filepaths" | "force" | "noCheckout" | "noUpdateHead"
  >
>;
export type GitLogInput = GitOpInput<LogParams>;
export type GitMergeInput = Pick<
  MergeParams,
  | "ours"
  | "theirs"
  | "message"
  | "author"
  | "committer"
  | "fastForward"
  | "fastForwardOnly"
  | "allowUnrelatedHistories"
>;
export type GitReadTextFileInput = {
  /** Commit oid or ref to read the file at. */
  ref: string;
  filepath: string;
};

export interface GitService {
  init(input?: GitInitInput): ReturnType<typeof igInit>;
  /** `filepaths` limits the walk to these paths (or folders under them). */
  status(input?: GitStatusInput): Promise<RepoStatus>;
  add(input: GitAddInput): ReturnType<typeof igAdd>;
  remove(input: GitRemoveInput): ReturnType<typeof igRemove>;
  /** Set the index entry for `filepath` to its version at `ref` (default
   *  `HEAD`), mode included; none when `ref` has no file there. */
  unstage(input: GitUnstageInput): ReturnType<typeof igResetIndex>;
  commit(input: GitCommitInput): ReturnType<typeof igCommit>;
  addAllAndCommit(input: GitAddAllAndCommitInput): Promise<string | null>;
  revertCommit(input: GitRevertCommitInput): Promise<string | null>;
  abortRevert(): Promise<void>;
  listBranches(input: GitListBranchesInput): ReturnType<typeof igListBranches>;
  createBranch(input: GitCreateBranchInput): ReturnType<typeof igBranch>;
  switchBranch(input: GitSwitchBranchInput): ReturnType<typeof igCheckout>;
  checkoutPaths(input: GitCheckoutPathsInput): ReturnType<typeof igCheckout>;
  log(input: GitLogInput): ReturnType<typeof igLog>;
  /** Read a text file's content as of a given ref/commit (for history diff/restore). */
  readTextFile(input: GitReadTextFileInput): Promise<string>;
  /** Where a push or pull of the checked-out branch goes, as git picks it
   *  from the repo's config; or why there's nowhere. */
  remoteTarget(direction: GitDirection): Promise<GitBranchTarget | GitNoTarget>;
  /** Push the branch, only ever forward, over the remote tip it reads.
   *  False when the remote already has it. */
  pushBranch(remote: GitRemote, target: GitBranchTarget): Promise<boolean>;
  /** Fast-forward the branch from its upstream; how many files changed.
   *  Refuses (`PullRefused`) before moving anything if local work is in
   *  the way. The files are updated first and the branch moved last. */
  pullBranch(remote: GitRemote, target: GitBranchTarget): Promise<number>;
  /** Every file path (`/`-separated) in a commit's tree (`ref`: oid or
   *  ref, default `HEAD`). */
  listFiles(input?: { ref?: string }): Promise<string[]>;
  /** A file's bytes as of a ref/commit; null when there's no file at
   *  that path (nothing, or a folder). With an empty `filepath`, `ref` is
   *  a blob's oid. */
  readFile(input: GitReadTextFileInput): Promise<Uint8Array | null>;
  /** The file paths whose content differs between two commits (oids or
   *  refs): added, modified, deleted or with a new mode, `/`-separated,
   *  sorted. A file swapped with a folder lists the path itself as well as
   *  the files in the folder. */
  changedFiles(from: string, to: string): Promise<string[]>;
  /** Store bytes as a blob; its oid. */
  writeBlob(bytes: Uint8Array): Promise<string>;
  /** A stored tree: `tree` (an oid) with `files` written into it, folders
   *  made as needed and modes kept. Neither the index nor the worktree is
   *  touched. */
  treeWith(input: { tree: string; files: { filepath: string; bytes: Uint8Array }[] }): Promise<string>;
  /** Point the index entry for `filepath` at a stored blob, without
   *  touching the worktree. The mode is the file's in `modeFrom` (a ref or
   *  oid), so the next commit doesn't change it. */
  stageBlob(input: { filepath: string; oid: string; modeFrom: string }): Promise<void>;
  /** Point a local ref at an object (a commit, or a blob), creating or
   *  moving it. */
  writeRef(ref: string, oid: string): Promise<void>;
  /** The full names of the local refs under a prefix (`refs/x/`), sorted. */
  listRefs(prefix: string): Promise<string[]>;
  deleteRef(ref: string): Promise<void>;
  /** The best common ancestor of two commits (oids or refs); null when
   *  they share no history. */
  mergeBase(a: string, b: string): Promise<string | null>;
  /** A config value (`remote.origin.url`, `user.name`), from the repo's
   *  own config; undefined when unset. */
  getConfig(path: string): Promise<string | undefined>;
  /** Set a value in the repo's own config. */
  setConfig(path: string, value: string): Promise<void>;
  /** The remote's branches (short names, sorted) and the one its HEAD
   *  points at (null when it has none, as an empty repo). */
  remoteBranches(remote: GitRemote): Promise<GitRemoteBranches>;
  /**
   * `git clone --single-branch --branch <branch>` into this service's repo,
   * which must not exist yet: init, `origin` set to `remote.url` with the
   * branch tracking it, fetch, check out. With `depth`, a shallow fetch.
   * Progress is read with `cloneProgress` while it runs; `cancelClone`
   * stops it (`Cancelled`) and leaves what was written for the caller to
   * remove.
   */
  clone(input: GitCloneInput): Promise<void>;
  /** The clone in progress; null when none runs. */
  cloneProgress(): Promise<GitCloneProgress | null>;
  cancelClone(): Promise<void>;
  /** The checked-out branch's short name; null when HEAD is detached. */
  currentBranch(): Promise<string | null>;
  /** Whether `.gitignore` / `info/exclude` patterns match a path, tracked
   *  or not. */
  isIgnored(filepath: string): Promise<boolean>;
  /** The remote's refs starting with any of `prefixes` (all when empty).
   *  `forPush` asks for the push advertisement, which a remote answers
   *  only to someone who may push (otherwise `AuthRequired`/`AuthFailed`). */
  listRemoteRefs(
    remote: GitRemote,
    prefixes?: string[],
    options?: { forPush?: boolean },
  ): Promise<GitRemoteRef[]>;
  /**
   * Fetch each ref's objects into the local store (a ref may point at any
   * object: a commit, with or without parents, or a blob). `oid` is null
   * for a ref the remote doesn't have. Branches also update their
   * `refs/remotes/origin/*` tracking refs; no other local ref is written.
   * `transient`: nothing will ever build on these objects (a presence
   * ref), so `sweepTransient` may drop the packs this fetch wrote. They're
   * marked on disk, so a later session drops them too.
   */
  fetchRefs(
    remote: GitRemote,
    refs: string[],
    options?: { transient?: boolean },
  ): Promise<GitRemoteRefResult[]>;
  /**
   * Drop what transient refs left behind: the loose objects `oids`, and
   * the packs of `transient` fetches older than `olderThanMs`, from this
   * session or an earlier one.
   */
  sweepTransient(input: { olderThanMs: number; oids?: string[] }): Promise<void>;
  /** Update one remote ref; see `GitPushRefInput` for what is refused. */
  pushRef(remote: GitRemote, input: GitPushRefInput): Promise<void>;
  /**
   * isomorphic-git's `merge`, with the injected `mergeDriver` deciding
   * text conflicts (isomorphic-git's diff3 when none). Like isomorphic-git,
   * it moves the branch ref but leaves the index and working tree alone.
   */
  merge(input: GitMergeInput): Promise<MergeResult>;
}

/**
 * A remote, as plain data. `credential` is an opaque reference (a name,
 * not a secret): the injected http client resolves it to an auth header
 * itself, so no token passes through JS on desktop.
 */
export type GitDirection = "push" | "pull";

/** Why a branch has nowhere to go: no repository, a detached HEAD, or no
 *  remote configured for it. */
export interface GitNoTarget {
  problem: string;
  kind: "not-a-repository" | "detached" | "no-remote";
}

export interface GitRemoteBranches {
  head: string | null;
  branches: string[];
}

export interface GitCloneInput {
  remote: GitRemote;
  branch: string;
  depth?: number;
}

/** Where a clone is: `fetching` while the pack downloads (no counts: the
 *  reply arrives whole), then `receiving` and `resolving` as it's indexed,
 *  then `checkout` as files are written. */
export interface GitCloneProgress {
  phase: "fetching" | "receiving" | "resolving" | "checkout";
  loaded: number;
  /** Unknown until the phase says. */
  total: number | null;
}

/** The checked-out branch and where it goes. */
export interface GitBranchTarget {
  /** The configured remote's name. */
  remote: string;
  url: string;
  branch: string;
  /** Its name on the remote (`refs/heads/…`). */
  remoteRef: string;
  /** It tracks a differently named branch there, which a push won't touch. */
  upstreamRenamed: boolean;
}

export interface GitRemote {
  /** The configured remote whose refspec/tracking namespace applies. */
  name?: string;
  url: string;
  credential?: string;
}

export interface GitRemoteRef {
  ref: string;
  oid: string;
}

export interface GitRemoteRefResult {
  ref: string;
  oid: string | null;
}

/**
 * One remote ref update; `oid` must be a commit (isomorphic-git can't push
 * a ref to a blob). A push without `force` is refused
 * (`NotFastForward`) unless the remote ref is absent or an ancestor of
 * `oid`; `force` is for refs only this device writes (presence, WIP).
 * `expect` compares the remote ref with what the caller last saw (`null`:
 * must not exist) and refuses with `RefConflict` otherwise. Either check
 * runs against the ref as the push finds it; the remote then applies the
 * update only if the ref hasn't moved since, and refuses it with
 * `PushRejected` otherwise.
 */
export type GitPushRefInput = {
  ref: string;
  force?: boolean;
  expect?: string | null;
} & ({ oid: string; delete?: never } | { delete: true; oid?: never });

/** The http port: one request, the whole reply. */
export interface GitHttpClient {
  request(request: GitHttpRequest): Promise<GitHttpResponse>;
}

export interface GitHttpRequest {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: Uint8Array;
  /** `GitRemote.credential`, for the client to authenticate with. */
  credential?: string;
}

export interface GitHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

export type GitMergeDriver = MergeDriverCallback;

/** What a service is handed beyond its repo; functions, so worker-side. */
export interface GitServiceDeps {
  /** Needed by the remote operations, which fail without one. */
  http?: GitHttpClient;
  mergeDriver?: GitMergeDriver;
}
