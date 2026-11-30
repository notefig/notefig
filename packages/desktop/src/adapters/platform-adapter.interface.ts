import type { Theme } from "@/components/theme-provider";
import type { PersistedCollectionPersistence } from "@tanstack/db-sqlite-persistence-core";
import type { HarnessDefinition } from "@notefig/shared/agent";
import type { AgentTransport, McpEndpoint } from "@notefig/agent";

export type FileSystemErrorType =
  | "not_found"
  | "permission_denied"
  | "handle_missing"
  | "already_exists"
  | "invalid_path"
  | "not_empty"
  | "is_directory"
  | "is_file"
  | "io_error"
  | "unknown";

export type FileSystemError = {
  path: string;
  type: FileSystemErrorType;
  message: string;
};

/**
 * Throwable form of FileSystemError — one class shared across platforms,
 * discriminated by the same FileSystemErrorType. Satisfies the
 * FileSystemError shape so it can be returned in Result/BatchResult as-is.
 */
export class FsError extends Error implements FileSystemError {
  constructor(
    readonly type: FileSystemErrorType,
    readonly path: string,
    message?: string,
  ) {
    super(message ?? `${type.replace(/_/g, " ")}: ${path}`);
    this.name = "FsError";
  }
}

/**
 * True when the error means the app lost access to the workspace folder and
 * the user can recover it (re-grant on web, OS settings on desktop, re-pick).
 */
export function isWorkspaceAccessError(error: unknown): error is FsError {
  return (
    error instanceof FsError &&
    (error.type === "permission_denied" || error.type === "handle_missing")
  );
}

/** One listing row from `readDirectory`. */
export interface DirectoryEntry {
  path: string;
  type: "file" | "directory";
}

export type Result<T, E = FileSystemError> =
  { ok: true; value: T } | { ok: false; error: E };

export type BatchResult<T> = {
  succeeded: T[];
  failed: FileSystemError[];
};

export type FileSystemMetadata = {
  path: string;
  type: "file" | "directory";
  size: number;
  modifiedAt: Date;
  createdAt: Date;
};

export type TextPromptOptions = {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  /** Mask what is typed (a token). */
  secret?: boolean;
};

export type MetadataChange = {
  type: "created" | "deleted" | "renamed";
  path: string;
  oldPath?: string; // populated only for rename events
  isDirectory: boolean;
};

export type MetadataChangeEvent = {
  /** The watch that produced this event — consumers route by it, so one
   *  workspace's events never reach another's handlers (MET-177). */
  watchId: string;
  changes: MetadataChange[];
};

export type ContentChange = {
  path: string;
  content: string;
  contentHash: string;
};

export type ContentChangeEvent = {
  /** See MetadataChangeEvent.watchId. */
  watchId: string;
  changes: ContentChange[];
};

/**
 * App-side ignore rules for listing/search/watch operations. Opt-in per
 * call: callers that must see the complete tree (notably the git storage
 * host) simply never pass them. Lists come from utils/ignore.ts and are
 * lowercased there.
 */
export type IgnoreRulesOption = {
  directories: string[];
  extensions: string[];
};

export type SearchOptions = {
  query: string;
  useRegex?: boolean;
  caseSensitive?: boolean;
  /** File pattern filter (e.g., "*.md", "*.txt") */
  filePattern?: string;
  /** Limit search to these file paths only. If omitted, adapter discovers files itself. */
  fileIncludes?: string[];
  /** Maximum number of results (default: 1000) */
  maxResults?: number;
  /** Skip ignored directories/extensions while discovering files. */
  ignore?: IgnoreRulesOption;
};

/**
 * What a search match reliably knows about itself, independent of raw
 * file coordinates. Line/columns deliberately don't cross this surface:
 * the editor renders a parsed document that doesn't contain the file's
 * bytes, so raw coordinates can never be mapped exactly — these three
 * facts can (see editor-position.ts).
 */
export type SearchTarget = {
  /** The exact matched text */
  matchText: string;
  /** Raw content of the line containing the match */
  lineText: string;
  /** 0-indexed occurrence among matches with the same text in this file */
  occurrence: number;
};

export type SearchMatch = SearchTarget & {
  /** Absolute path to the file */
  filePath: string;
};

/**
 * Watcher events, delivered on the fs surface rather than the general
 * platform bus so that surface is self-contained. The `fs-` prefixed names
 * are kept deliberately: they are the same strings the Rust watcher emits
 * (`file_watcher.rs`), so the wire name stays greppable from the consumer.
 */
export type FsChangeEvent =
  | { type: "fs-metadata-changed"; payload: MetadataChangeEvent }
  | { type: "fs-content-changed"; payload: ContentChangeEvent };

export type FsChangeListener = (event: FsChangeEvent) => void;

/** Window/OS-level events. Watcher events live on the fs surface instead. */
export type PlatformEvent =
  | { type: "theme-changed"; payload: Theme }
  | { type: "folder-selected"; payload: string }
  | { type: "file-dropped"; payload: string[] }
  | { type: "zoom-changed"; payload: number };

export type PlatformEventListener = (event: PlatformEvent) => void;

export type UpdateFlow = "download-restart" | "refresh";

export type UpdateCheckResult =
  | {
      status: "available";
      flow: UpdateFlow;
      version: string;
      body?: string;
    }
  | {
      status: "up-to-date";
      flow: UpdateFlow;
    }
  | {
      status: "error";
      error: string;
    };

export type UpdateApplyProgress =
  | {
      status: "downloading";
      downloaded: number;
      total: number | null;
    }
  | {
      status: "ready";
    }
  | {
      status: "applied";
    }
  | {
      status: "error";
      error: string;
    };

export type UpdateRestartResult =
  | {
      status: "restarted";
    }
  | {
      status: "error";
      error: string;
    };

export interface PlatformUpdater {
  check(): Promise<UpdateCheckResult>;
  apply(): AsyncGenerator<UpdateApplyProgress, void, void>;
  restart(): Promise<UpdateRestartResult>;
}

/**
 * File system surface: files, directories, metadata, watching, search, and
 * the two properties of the fs backend that callers must be able to reach
 * alongside it (asset URL resolution and permission re-acquisition — the FS
 * Access API needs both).
 */
export interface FileSystemSurface {
  /**
   * (Re)acquire access to a workspace folder after a permission failure.
   * On web this MUST run inside a user gesture (it calls
   * handle.requestPermission); elsewhere it's a no-op returning true.
   */
  requestWorkspaceAccess(workspacePath: string): Promise<boolean>;

  /**
   * Read directory contents. Entries carry the type the walk already knows
   * — callers must never re-derive file-vs-directory with a second stat
   * pass (or a second whole walk).
   * @returns Result with typed entries (absolute paths)
   */
  readDirectory(
    path: string,
    options?: {
      recursive?: boolean;
      includeFiles?: boolean;
      includeDirectories?: boolean;
      includeHidden?: boolean;
      /** Opt-in ignore filtering; omitted ⇒ complete listing (git host path). */
      ignore?: IgnoreRulesOption;
    },
  ): Promise<Result<DirectoryEntry[]>>;

  /**
   * Create directories (creates parent directories if needed)
   * @param options.exclusive - Fail on a directory that already exists, so
   *   a caller that removes it on failure only removes one it made
   * @returns Batch result with succeeded paths and failed operations
   */
  createDirectories(
    paths: string[],
    options?: { exclusive?: boolean },
  ): Promise<BatchResult<string>>;

  /**
   * Delete directories
   * @param options.recursive - If true, delete non-empty directories
   * @returns Batch result with succeeded paths and failed operations
   */
  deleteDirectories(
    paths: string[],
    options?: { recursive?: boolean },
  ): Promise<BatchResult<string>>;

  /**
   * Move/rename a directory
   * @returns Result indicating success or failure
   */
  moveDirectory(oldPath: string, newPath: string): Promise<Result<void>>;

  /**
   * Read file contents
   * @returns Batch result with file data for succeeded reads and errors for failures
   */
  readFiles(
    paths: string[],
  ): Promise<BatchResult<{ path: string; content: string }>>;

  /**
   * Read binary file contents
   * @returns Batch result with binary data for succeeded reads and errors for failures
   */
  readBinaryFiles(
    paths: string[],
  ): Promise<BatchResult<{ path: string; data: Uint8Array }>>;

  /**
   * Bytes `[offset, offset + length)` of one file, cut short at its end.
   * Git reads a packfile's objects this way instead of the whole pack.
   * @throws FsError
   */
  readBinaryRange(path: string, offset: number, length: number): Promise<Uint8Array>;

  /**
   * Write/update files (creates or updates)
   * Creates parent directories if they don't exist
   * @returns Batch result with succeeded paths and failed operations
   */
  writeFiles(
    files: { path: string; content: string }[],
  ): Promise<BatchResult<string>>;

  /**
   * Create empty files
   * Creates parent directories if they don't exist
   * @returns Batch result with succeeded paths and failed operations
   */
  createFiles(paths: string[]): Promise<BatchResult<string>>;

  /**
   * Delete files
   * @returns Batch result with succeeded paths and failed operations
   */
  deleteFiles(paths: string[]): Promise<BatchResult<string>>;

  /**
   * Move/rename a file
   * @returns Result indicating success or failure
   */
  moveFile(oldPath: string, newPath: string): Promise<Result<void>>;

  /**
   * Copy a file
   * @returns Result indicating success or failure
   */
  copyFile(from: string, to: string): Promise<Result<void>>;

  /**
   * Write binary files (images, videos, audio, etc.)
   * Creates parent directories if they don't exist
   * @param files - Array of objects containing path and binary data
   * @returns Batch result with succeeded paths and failed operations
   */
  writeBinaryFiles(
    files: { path: string; data: Uint8Array }[],
  ): Promise<BatchResult<string>>;

  /**
   * Resolve a relative asset path to a displayable URL
   * In Tauri: converts to asset:// protocol
   * In Browser: creates blob URL from IndexedDB
   * @param relativePath - Relative path from workspace root
   * @param workspacePath - Absolute path to the workspace directory
   * @returns Resolved URL for display (absolute URL or blob URL)
   */
  resolveAssetUrl(relativePath: string, workspacePath: string): Promise<string>;

  /**
   * Check if paths exist
   * @returns Array of existence results (never fails, returns exists: false for errors)
   */
  exists(
    paths: string[],
  ): Promise<{ path: string; exists: boolean; type?: "file" | "directory" }[]>;

  /**
   * Get file/directory metadata
   * @returns Batch result with metadata for succeeded operations
   */
  getMetadata(paths: string[]): Promise<BatchResult<FileSystemMetadata>>;

  /**
   * Start watching directories for metadata changes (creates, deletes, renames)
   * Watches recursively - will detect all changes within the directory tree
   * @param paths - Directory paths to watch
   * @param watchId - Unique identifier for this watch session
   * @param options.ignore - Drop events for ignored directories/extensions
   * @returns Promise that resolves when watching starts
   */
  startWatchingMetadata(
    paths: string[],
    watchId: string,
    options?: { ignore?: IgnoreRulesOption },
  ): Promise<void>;

  /**
   * Start or update watching individual files for content changes
   * Automatically reconciles changes: adds new files, removes files no longer in list
   * Pass the complete list of files to watch each time - platform handles reconciliation
   * @param paths - File paths to watch (absolute paths)
   * @param watchId - Unique identifier for this watch session
   * @returns Promise that resolves when watching starts/updates
   */
  startWatchingContent(paths: string[], watchId: string): Promise<void>;

  /**
   * Stop watching paths
   * @param watchId - Unique identifier for the watch session to stop
   * @returns Promise that resolves when watching stops
   */
  stopWatching(watchId: string): Promise<void>;

  /**
   * Subscribe to watcher change events for every active watch session.
   * Events are not scoped per watchId — the platform emits them for the
   * whole app, and callers filter by workspace themselves (see
   * modules/files/file-sync.ts).
   * @returns Cleanup function to remove the listener
   */
  onFsEvent(listener: FsChangeListener): () => void;

  /**
   * Search content in files within a directory.
   *
   * @param directory - Directory path to search in
   * @param options - Search options
   * @returns Promise resolving to array of search matches
   */
  searchContent(
    directory: string,
    options: SearchOptions,
  ): Promise<SearchMatch[]>;
}

/**
 * Local process surface. Per MET-119 these keep their agent-specific
 * contracts verbatim — they are regrouped here, not generalized.
 */
export interface ProcessSurface {
  /**
   * Create the agent transport for a new task. Desktop spawns the harness as
   * a local child process (Tauri stdio transport); other platforms plug in
   * their own transport here (e.g. a relay transport) without the agent
   * service ever knowing a transport constructor exists.
   */
  createAgentTransport(spec: {
    taskId: string;
    harness: HarnessDefinition;
    workspacePath: string;
    /**
     * Per-task env on top of the harness's static env — e.g. the
     * OPENCODE_CONFIG path registering this task's MCP server
     * (mcpRegistration: "opencode-config").
     */
    extraEnv?: Record<string, string>;
  }): AgentTransport;

  /**
   * Create the endpoint for a task's app-tools MCP server (Stage 3.5) —
   * same construction contract as `createAgentTransport` right above: a
   * dumb constructor that does nothing async. The caller calls `start()`
   * itself and reads `mcpServer` off the returned instance afterward
   * (populated after start, same pattern as `spawnInfo`) to build ACP
   * `session/new.mcpServers` or a harness config. Deliberately not an
   * AgentTransport: harnesses may run several concurrent instances of the
   * server command, so requests arrive with a per-connection `respond`
   * instead of a single line channel (see McpEndpoint). Desktop's instance
   * spawns its own binary as a stdio↔loopback-TCP relay (`McpServer::Stdio`,
   * mandatory per the ACP spec, unlike `http`/`sse`); other platforms plug
   * in their own mechanism without `mcp-server.ts` or `acp-client.ts` ever
   * seeing a port or process.
   */
  createMcpEndpoint(spec: { taskId: string }): McpEndpoint;

  /**
   * Run a script through the user's local login shell and capture its
   * output. A raw execution primitive — this adapter has no notion of what
   * the script does (harness discovery is the first caller, from
   * src/modules/agents/harness-discovery.ts, which owns all script-building and
   * output-parsing). Desktop-only capability: no equivalent exists on a
   * web/relay platform, so non-desktop adapters reject it, same as
   * `createAgentTransport`'s placeholder above.
   */
  runShellCommand(
    script: string,
  ): Promise<{ stdout: string; exitCode: number }>;
}

/**
 * SQLite-backed storage for persisted TanStack DB collections.
 *
 * Driver-level only: the adapter never names a collection. Ids, schemas and
 * `schemaVersion` belong above it, in the entities layer.
 */
export interface DbSurface {
  /**
   * The shared persistence every persisted collection is built on. Synchronous
   * because collections are defined at module scope, and it touches no storage
   * — the database file, and on web the OPFS entry and its worker, are created
   * by the first collection query.
   */
  get(): PersistedCollectionPersistence;
}

/**
 * One vocabulary for "what state is this in", shared by the sidebar's row
 * glyphs (`components/agent/status-glyph.tsx`) and whatever the platform
 * shows outside the window (`AppStatus` below): a menu-bar item and a
 * sidebar row say the same thing about the same session or prompt.
 */
export type StatusMark =
  | "starting"
  | "running"
  | "queued"
  | "idle"
  | "done"
  | "cancelled"
  | "error"
  | "unavailable"
  | "auth"
  /** Something finished here since the user last looked. */
  | "attention-bau"
  /** Something failed or is asking. */
  | "attention-error";

/** What leads an entry: its status mark, or the kind of thing it is. */
export type AppStatusGlyph = StatusMark | "document";

/** One thing the user can jump to from outside the window. */
export interface AppStatusEntry {
  /** Unique across the whole `AppStatus` — the platform hands it back. */
  id: string;
  label: string;
  /** A short trailing note: the turn's state, a project name, a time ago. */
  detail?: string;
  mark?: AppStatusGlyph;
  /** What picking it does — the app owns the behaviour, not the platform. */
  activate: () => void;
}

export interface AppStatusSection {
  id: string;
  title: string;
  entries: AppStatusEntry[];
}

export interface AppStatusAction {
  id: string;
  label: string;
  activate: () => void;
}

/**
 * What the app would tell a glance from outside its window: whether anything
 * needs the user, the few things they were last working with, and the
 * general ways in. Platform-neutral — a desktop shows it as a menu-bar item,
 * another platform may show it elsewhere or not at all. The app publishes a
 * fresh value whenever the underlying state changes; the platform decides
 * what a change costs it.
 */
export interface AppStatus {
  /** The most pressing unseen mark across everything, or nothing to point at. */
  attention: StatusMark | null;
  sections: AppStatusSection[];
  actions: AppStatusAction[];
}

/** Window/OS-level shell: dialogs, external links, chrome, platform events. */
export interface PlatformUiSurface {
  /**
   * Opens a directory picker dialog
   * @param title - Title for the picker dialog
   * @returns the selected directory path, or null if cancelled
   */
  pickDirectory(title: string): Promise<string | null>;

  /** The user's Documents folder; null where there is none (the web). */
  documentsDir(): Promise<string | null>;

  /**
   * Ask the user for a single line of text (e.g. a link URL).
   * window.prompt is not implemented inside the Tauri webview, so callers
   * must go through this affordance instead.
   * @returns the entered text, or null if the user cancelled
   */
  promptText(options: TextPromptOptions): Promise<string | null>;

  /**
   * Open a URL in the system's default browser.
   * @param url — must be http(s) or mailto; other schemes are ignored
   */
  openExternal(url: string): Promise<void>;

  /**
   * Show `path` (absolute) selected in the system's file manager. Absent
   * where there is no file manager to show it in (the web).
   */
  revealInFolder?(path: string): Promise<void>;

  /** Toggle application fullscreen state. */
  toggleFullscreen(): Promise<void>;

  /**
   * Zoom one level up (1) or down (-1) from where the window is, as the
   * platform's own zoom choices go; nothing past either end. Absent where
   * the platform doesn't own the zoom (the web: the browser does).
   */
  stepZoom?(direction: 1 | -1): Promise<void>;

  /**
   * Show `status` outside the window (see `AppStatus`). Fire-and-forget: a
   * platform with nowhere to show it ignores the call.
   */
  publishAppStatus(status: AppStatus): void;

  /**
   * Run `prepare` before the app quits (a goodbye to the network). The quit
   * waits for it, but never more than a few seconds. A platform that can't
   * hold a quit never calls it.
   * @returns Cleanup function: no longer run on quit
   */
  onQuit(prepare: () => Promise<void>): () => void;

  /**
   * Adds a platform event listener.
   * @returns Cleanup function to remove the listener
   */
  addEventListener(callback: PlatformEventListener): () => void;

  /** Removes a platform event listener. */
  removeEventListener(callback: PlatformEventListener): void;
}

/** One git smart-HTTP request (the `@notefig/git` http port's shape). */
export interface GitHttpRequestSpec {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: Uint8Array;
  /** The repository whose git config applies when finding the credential. */
  credential?: string;
}

export interface GitHttpResponseSpec {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

/** Thrown by a surface the platform does not have (git remotes on the web). */
export class PlatformUnsupportedError extends Error {
  override name = "PlatformUnsupportedError";
}

/**
 * Git's HTTP transport. Desktop sends it from Rust: HTTPS only,
 * no CORS, and the remote's credential added there, so a token never
 * reaches JS. Resolves with any status; rejects only when no response
 * arrived (network failure, timeout).
 */
export interface GitHttpSurface {
  readonly supported: boolean;
  request(request: GitHttpRequestSpec): Promise<GitHttpResponseSpec>;
}

/** Where a remote's credential comes from, in the order tried: a token
 *  pasted for the project, the user's Git accounts token for the host,
 *  git's credential helper, the GitHub CLI. */
export type CredentialSource = "stored" | "account" | "git" | "github-cli" | "gitlab-cli";

/** The credential used for a remote: never the secret. */
export interface CredentialStatus {
  source: CredentialSource;
  username: string;
}

/**
 * Credentials for git remotes, resolved and used in Rust. Write-only from
 * JS: each call answers with the credential now in use (null: none found,
 * paste a token), never with a secret.
 */
export interface CredentialsSurface {
  readonly supported: boolean;
  status(remoteUrl: string, repoPath: string): Promise<CredentialStatus | null>;
  /** Keep a pasted token for the remote (in the OS keychain); it comes
   *  first from then on. */
  set(remoteUrl: string, repoPath: string, token: string): Promise<CredentialStatus | null>;
  /** Forget the pasted token: back to the user's git credentials. */
  delete(remoteUrl: string, repoPath: string): Promise<CredentialStatus | null>;
  /** Every account on each host Git accounts covers (GitHub, GitLab),
   *  each host's default first: those added, then the user's own tools'. */
  accounts(): Promise<GitAccount[]>;
  /** Forget what every remote was found to sign in with (or not), then
   *  list the accounts: picks up a sign-in made with the user's own tools. */
  refreshAccounts(): Promise<GitAccount[]>;
  /** Add an account on `host` with a pasted token, once the host accepts
   *  it (replacing the token of one already added). Rejects with why not;
   *  answers with every account after. */
  addAccount(host: string, token: string): Promise<GitAccount[]>;
  /** Remove an account added on `host`. */
  removeAccount(host: string, login: string): Promise<GitAccount[]>;
  /** Make an added account its host's default. */
  setDefaultAccount(host: string, login: string): Promise<GitAccount[]>;
  /** The account chosen for the remote `url`; null: the host's default. */
  remoteAccount(remoteUrl: string): Promise<string | null>;
  /** Sign in to `url` as `login`, or (null) as the host's default. */
  setRemoteAccount(remoteUrl: string, login: string | null): Promise<void>;
  /** The user's repositories across their accounts on each host; hosts
   *  they aren't signed in to are left out. */
  hostRepos(): Promise<HostListing[]>;
  /** Create an empty private repository under the account `login` on
   *  `host`. Rejects with what to do instead. */
  createHostRepo(host: string, login: string, name: string): Promise<HostRepo>;
}

/** One account the user can sign in to a host as. */
export interface GitAccount {
  host: string;
  /** Where its token comes from: added in Notefig, or the user's tools. */
  source: Exclude<CredentialSource, "stored">;
  /** Their login on the host, when it answered. */
  login: string | null;
  /** What every remote on the host signs in with unless one is chosen. */
  isDefault: boolean;
  /** The host refused the token. */
  rejected: boolean;
}

/** A repository on a host, from its API. */
export interface HostRepo {
  host: string;
  /** `owner/name`. */
  fullName: string;
  /** Its HTTPS clone URL. */
  url: string;
  private: boolean;
  defaultBranch: string | null;
  /** In KiB, where the host says (GitHub). */
  sizeKb: number | null;
  /** The login of the account that sees it. */
  account: string | null;
}

export interface HostListing {
  host: string;
  repos: HostRepo[];
}

/**
 * Platform adapter: one object composed of per-concern surfaces, so each
 * surface is self-contained and can be reasoned about (and swapped) on its
 * own. Construction is synchronous and side-effect free — see the lifecycle
 * invariance note on MET-118.
 *
 * Note `getGitStorageHost` is deliberately absent: the git host is built
 * purely on fs operations and now lives above the adapter, in
 * `createGitStorageHost` (git-storage-host.ts).
 */
export interface IPlatformAdapter {
  fs: FileSystemSurface;
  proc: ProcessSurface;
  db: DbSurface;
  ui: PlatformUiSurface;
  updates: PlatformUpdater;
  gitHttp: GitHttpSurface;
  credentials: CredentialsSurface;
}
