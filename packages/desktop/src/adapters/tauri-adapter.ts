import type {
  AppStatus,
  DbSurface,
  FileSystemSurface,
  FsChangeListener,
  IPlatformAdapter,
  PlatformEvent,
  PlatformEventListener,
  PlatformUiSurface,
  PlatformUpdater,
  ProcessSurface,
  Result,
  BatchResult,
  DirectoryEntry,
  FileSystemError,
  FileSystemMetadata,
  MetadataChangeEvent,
  ContentChangeEvent,
  SearchOptions,
  SearchMatch,
  TextPromptOptions,
  IgnoreRulesOption,
  CredentialStatus,
  CredentialsSurface,
  GitAccount,
  HostListing,
  HostRepo,
  GitHttpRequestSpec,
  GitHttpResponseSpec,
  GitHttpSurface,
} from "./platform-adapter.interface";
import { FsError } from "./platform-adapter.interface";
import { createTauriDb } from "./tauri-db";
import { requestTextPrompt } from "@/utils/text-prompt";
import { path as pathutil } from "@/utils/path";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import type { HarnessDefinition } from "@notefig/shared/agent";
import { resolveHarnessSpawn } from "@notefig/shared/agent";
import type { AgentTransport, McpEndpoint } from "@notefig/agent";
import { TauriStdioTransport } from "@/modules/agents/tauri-stdio-transport";
import { TauriMcpTransport } from "@/modules/agents/tauri-mcp-transport";

import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * Classify a *thrown* invoke error (capability/scope violations, OS-level
 * throws) into a typed FileSystemError. Rust-mapped errors come back as
 * values, not throws, so string matching is the only signal here.
 */
function classifyInvokeError(path: string, error: unknown): FileSystemError {
  const message = error instanceof Error ? error.message : String(error);
  const isPermission =
    /permission denied|os error 1\b|not allowed|forbidden|scope/i.test(message);
  return new FsError(
    isPermission ? "permission_denied" : "io_error",
    path,
    message,
  );
}

/**
 * Ignore config as Rust command args. Absent ⇒ nulls, i.e. no filtering —
 * the shape every caller that must see the complete tree (git storage
 * host) gets by simply not passing `ignore`.
 */
function ignoreArgs(ignore?: IgnoreRulesOption): {
  ignoreDirectories: string[] | null;
  ignoreExtensions: string[] | null;
} {
  return {
    ignoreDirectories: ignore?.directories ?? null,
    ignoreExtensions: ignore?.extensions ?? null,
  };
}

/**
 * `publish_app_status`'s payload (app_status.rs): the status with every
 * callback replaced by the id the platform hands back on activation.
 */
function appStatusWire(status: AppStatus) {
  return {
    attention: status.attention,
    sections: status.sections.map(({ id, title, entries }) => ({
      id,
      title,
      entries: entries.map(({ id, label, detail, mark }) => ({
        id,
        label,
        detail: detail ?? null,
        mark: mark ?? null,
      })),
    })),
    actions: status.actions.map(({ id, label }) => ({ id, label })),
  };
}

function appStatusActivations(status: AppStatus): Map<string, () => void> {
  const items = [...status.sections.flatMap((s) => s.entries), ...status.actions];
  return new Map(items.map((item) => [item.id, item.activate]));
}

// ---------- Git HTTP and credentials ----------

/** Rust rejects with the sentence to show, as a string. */
const sentence = <T>(call: Promise<T>): Promise<T> =>
  call.catch((error: unknown) => {
    throw new Error(String(error));
  });

// `git_http.rs` takes the body raw on the IPC channel and the rest in one
// header, and answers with one buffer: a 4-byte big-endian length, the
// JSON `{status, headers}` it measures, then the body.

export const GIT_HTTP_META_HEADER = "x-notefig-git-http";

export function encodeGitHttpMeta({ url, method, headers, credential }: GitHttpRequestSpec): string {
  return encodeURIComponent(JSON.stringify({ url, method, headers, credential }));
}

export function decodeGitHttpResponse(buffer: ArrayBuffer): GitHttpResponseSpec {
  const bytes = new Uint8Array(buffer);
  const metaLength = bytes.length < 4 ? Infinity : new DataView(buffer).getUint32(0);
  if (bytes.length < 4 + metaLength) throw new Error("Truncated git HTTP response.");
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + metaLength))) as {
    status: number;
    headers: Record<string, string>;
  };
  return { ...meta, body: bytes.slice(4 + metaLength) };
}

export class TauriPlatformAdapter implements IPlatformAdapter {
  // The last published status's callbacks by id, and what the native side
  // was last told to show — so a republish whose only change is a callback
  // identity costs no native menu rebuild.
  private appStatusActivations = new Map<string, () => void>();
  private lastAppStatusWire: string | null = null;
  private appStatusUnlisten: Promise<UnlistenFn> | null = null;
  private quitPreparations = new Set<() => Promise<void>>();
  private quitUnlisten: Promise<UnlistenFn> | null = null;

  // Two listener registries, one native subscription. Splitting the bus
  // across the fs and ui surfaces must not change *when* Tauri's `listen()`
  // calls happen, so both registries share one refcount: the native
  // subscriptions are set up when the first listener of either kind arrives
  // and torn down when the last one leaves, exactly as the single bus did.
  private uiListeners: Set<PlatformEventListener> = new Set();
  private fsListeners: Set<FsChangeListener> = new Set();
  private unlistenFns: Promise<UnlistenFn>[] = [];

  readonly fs: FileSystemSurface = {
    requestWorkspaceAccess: this.requestWorkspaceAccess.bind(this),
    readDirectory: this.readDirectory.bind(this),
    createDirectories: this.createDirectories.bind(this),
    deleteDirectories: this.deleteDirectories.bind(this),
    moveDirectory: this.moveDirectory.bind(this),
    readFiles: this.readFiles.bind(this),
    readBinaryFiles: this.readBinaryFiles.bind(this),
    readBinaryRange: this.readBinaryRange.bind(this),
    writeFiles: this.writeFiles.bind(this),
    createFiles: this.createFiles.bind(this),
    deleteFiles: this.deleteFiles.bind(this),
    moveFile: this.moveFile.bind(this),
    copyFile: this.copyFile.bind(this),
    writeBinaryFiles: this.writeBinaryFiles.bind(this),
    resolveAssetUrl: this.resolveAssetUrl.bind(this),
    exists: this.exists.bind(this),
    getMetadata: this.getMetadata.bind(this),
    startWatchingMetadata: this.startWatchingMetadata.bind(this),
    startWatchingContent: this.startWatchingContent.bind(this),
    stopWatching: this.stopWatching.bind(this),
    onFsEvent: this.onFsEvent.bind(this),
    searchContent: this.searchContent.bind(this),
  };

  readonly proc: ProcessSurface = {
    createAgentTransport: this.createAgentTransport.bind(this),
    createMcpEndpoint: this.createMcpEndpoint.bind(this),
    runShellCommand: this.runShellCommand.bind(this),
  };

  readonly db: DbSurface = createTauriDb();

  readonly ui: PlatformUiSurface = {
    pickDirectory: this.pickDirectory.bind(this),
    documentsDir: async () => (await import("@tauri-apps/api/path")).documentDir(),
    promptText: this.promptText.bind(this),
    openExternal: this.openExternal.bind(this),
    revealInFolder: (path) => revealItemInDir(path),
    toggleFullscreen: this.toggleFullscreen.bind(this),
    stepZoom: (direction) => invoke("step_zoom", { direction }),
    publishAppStatus: this.publishAppStatus.bind(this),
    onQuit: this.onQuit.bind(this),
    addEventListener: this.addEventListener.bind(this),
    removeEventListener: this.removeEventListener.bind(this),
  };

  // Built once so `check()` and `apply()` share the `pendingUpdate` closure —
  // the same instance the old `getUpdater()` memoized. Construction is a
  // plain object literal (the plugin imports are inside the methods), so
  // building it eagerly does no work at boot.
  readonly updates: PlatformUpdater = this.createUpdater();

  // Git's transport and tokens live in Rust (git_http.rs, credentials.rs).
  readonly gitHttp: GitHttpSurface = {
    supported: true,
    request: async (request) =>
      decodeGitHttpResponse(
        await invoke<ArrayBuffer>("git_http_request", request.body ?? new Uint8Array(0), {
          headers: { [GIT_HTTP_META_HEADER]: encodeGitHttpMeta(request) },
        }),
      ),
  };
  readonly credentials: CredentialsSurface = {
    supported: true,
    status: (remoteUrl, repoPath) =>
      invoke<CredentialStatus | null>("credentials_status", { remoteUrl, repoPath }),
    set: (remoteUrl, repoPath, token) =>
      invoke<CredentialStatus | null>("credentials_set", { remoteUrl, repoPath, token }),
    delete: (remoteUrl, repoPath) =>
      invoke<CredentialStatus | null>("credentials_delete", { remoteUrl, repoPath }),
    accounts: () => invoke<GitAccount[]>("git_accounts_list"),
    refreshAccounts: () => invoke<GitAccount[]>("git_accounts_refresh"),
    addAccount: (host, token) => sentence(invoke<GitAccount[]>("git_accounts_set", { host, token })),
    removeAccount: (host, login) => sentence(invoke<GitAccount[]>("git_accounts_delete", { host, login })),
    setDefaultAccount: (host, login) => sentence(invoke<GitAccount[]>("git_accounts_set_default", { host, login })),
    remoteAccount: (remoteUrl) => invoke<string | null>("credentials_remote_account", { remoteUrl }),
    setRemoteAccount: (remoteUrl, login) => sentence(invoke<void>("credentials_set_remote_account", { remoteUrl, login })),
    hostRepos: () => invoke<HostListing[]>("host_repos_list"),
    createHostRepo: (host, login, name) => sentence(invoke<HostRepo>("host_repos_create", { host, login, name })),
  };

  private async pickDirectory(title: string): Promise<string | null> {
    const result = await open({
      title: title,
      directory: true,
      multiple: false,
    });

    return Array.isArray(result) ? result[0] : result;
  }

  private async requestWorkspaceAccess(
    _workspacePath: string,
  ): Promise<boolean> {
    // Desktop has no permission prompt to trigger — the user flips the OS
    // setting (macOS Files and Folders) and retries.
    return true;
  }

  private async promptText(options: TextPromptOptions): Promise<string | null> {
    // The Tauri dialog plugin has no text-input dialog, and window.prompt is
    // a no-op inside the webview — use the in-app dialog bridge.
    return requestTextPrompt(options);
  }

  private openExternal(url: string): Promise<void> {
    // x-apple.systempreferences deep-links into macOS System Settings
    // (e.g. Privacy & Security → Files and Folders for fs re-grants).
    const allowed = /^(https?|mailto):|^x-apple\.systempreferences:/i;
    if (allowed.test(url)) {
      openUrl(url);
    }
    return Promise.resolve();
  }

  private async readDirectory(
    path: string,
    options?: {
      recursive?: boolean;
      includeFiles?: boolean;
      includeDirectories?: boolean;
      includeHidden?: boolean;
      ignore?: IgnoreRulesOption;
    },
  ): Promise<Result<DirectoryEntry[]>> {
    try {
      const result = await invoke<{
        ok: boolean;
        value?: DirectoryEntry[];
        error?: FileSystemError;
      }>("read_directory", {
        path,
        recursive: options?.recursive ?? false,
        includeFiles: options?.includeFiles ?? true,
        includeDirectories: options?.includeDirectories ?? true,
        includeHidden: options?.includeHidden ?? false,
        ...ignoreArgs(options?.ignore),
      });

      if (result.ok && result.value) {
        return { ok: true, value: result.value };
      } else {
        return { ok: false, error: result.error! };
      }
    } catch (error) {
      return { ok: false, error: classifyInvokeError(path, error) };
    }
  }

  private async createDirectories(
    paths: string[],
    options?: { exclusive?: boolean },
  ): Promise<BatchResult<string>> {
    try {
      const result = await invoke<BatchResult<string>>("create_directories", {
        paths,
        exclusive: options?.exclusive ?? false,
      });
      return result;
    } catch (error) {
      return {
        succeeded: [],
        failed: paths.map((path) => classifyInvokeError(path, error)),
      };
    }
  }

  private async deleteDirectories(
    paths: string[],
    options?: { recursive?: boolean },
  ): Promise<BatchResult<string>> {
    try {
      const result = await invoke<BatchResult<string>>("delete_directories", {
        paths,
        recursive: options?.recursive ?? false,
      });
      return result;
    } catch (error) {
      return {
        succeeded: [],
        failed: paths.map((path) => classifyInvokeError(path, error)),
      };
    }
  }

  private async moveDirectory(
    oldPath: string,
    newPath: string,
  ): Promise<Result<void>> {
    try {
      const result = await invoke<{ ok: boolean; error?: FileSystemError }>(
        "move_directory",
        { oldPath, newPath },
      );

      if (result.ok) {
        return { ok: true, value: undefined };
      } else {
        return { ok: false, error: result.error! };
      }
    } catch (error) {
      return { ok: false, error: classifyInvokeError(oldPath, error) };
    }
  }

  // Document content rides the raw IPC channel too: UTF-8 bytes both ways
  // (decoded/encoded at this seam), so autosaves and file opens skip the
  // JSON string escape + main-thread parse of whole documents. The Rust
  // side still validates UTF-8 on read, so decoding here cannot replace.
  private async readFiles(
    paths: string[],
  ): Promise<BatchResult<{ path: string; content: string }>> {
    const decoder = new TextDecoder();
    const result: BatchResult<{ path: string; content: string }> = {
      succeeded: [],
      failed: [],
    };
    await Promise.all(
      paths.map(async (path) => {
        try {
          const buffer = await invoke<ArrayBuffer>("read_file", { path });
          result.succeeded.push({ path, content: decoder.decode(buffer) });
        } catch (error) {
          result.failed.push(TauriPlatformAdapter.toFileSystemError(path, error));
        }
      }),
    );
    return result;
  }

  /** A raw-body command's rejection is the serialized FileSystemError. */
  private static toFileSystemError(
    path: string,
    error: unknown,
  ): FileSystemError {
    if (
      typeof error === "object" &&
      error !== null &&
      typeof (error as FileSystemError).type === "string" &&
      typeof (error as FileSystemError).message === "string"
    ) {
      const typed = error as FileSystemError;
      return new FsError(typed.type, typed.path || path, typed.message);
    }
    return classifyInvokeError(path, error);
  }

  // Binary payloads ride Tauri's raw IPC channel (ArrayBuffer both ways) —
  // the old batch commands serialized every byte as a JSON number, which
  // made the webview parse a 10MB packfile as ~35MB of JSON text on its
  // main thread. The batch signature stays (browser adapters and callers
  // are batch-shaped); each entry is one raw invoke.
  private async readBinaryFiles(
    paths: string[],
  ): Promise<BatchResult<{ path: string; data: Uint8Array }>> {
    const result: BatchResult<{ path: string; data: Uint8Array }> = {
      succeeded: [],
      failed: [],
    };
    await Promise.all(
      paths.map(async (path) => {
        try {
          const buffer = await invoke<ArrayBuffer>("read_binary_file", {
            path,
          });
          result.succeeded.push({ path, data: new Uint8Array(buffer) });
        } catch (error) {
          result.failed.push(TauriPlatformAdapter.toFileSystemError(path, error));
        }
      }),
    );
    return result;
  }

  private async readBinaryRange(path: string, offset: number, length: number): Promise<Uint8Array> {
    try {
      return new Uint8Array(await invoke<ArrayBuffer>("read_binary_range", { path, offset, length }));
    } catch (error) {
      throw TauriPlatformAdapter.toFileSystemError(path, error);
    }
  }

  private async writeFiles(
    files: { path: string; content: string }[],
  ): Promise<BatchResult<string>> {
    const encoder = new TextEncoder();
    const result: BatchResult<string> = { succeeded: [], failed: [] };
    await Promise.all(
      files.map(async (file) => {
        try {
          await invoke<string>("write_file", encoder.encode(file.content), {
            headers: { "x-notefig-path": encodeURIComponent(file.path) },
          });
          result.succeeded.push(file.path);
        } catch (error) {
          result.failed.push(
            TauriPlatformAdapter.toFileSystemError(file.path, error),
          );
        }
      }),
    );
    return result;
  }

  private async createFiles(paths: string[]): Promise<BatchResult<string>> {
    try {
      const result = await invoke<BatchResult<string>>("create_files", {
        paths,
      });
      return result;
    } catch (error) {
      return {
        succeeded: [],
        failed: paths.map((path) => classifyInvokeError(path, error)),
      };
    }
  }

  private async deleteFiles(paths: string[]): Promise<BatchResult<string>> {
    try {
      const result = await invoke<BatchResult<string>>("delete_files", {
        paths,
      });
      return result;
    } catch (error) {
      return {
        succeeded: [],
        failed: paths.map((path) => classifyInvokeError(path, error)),
      };
    }
  }

  private async moveFile(
    oldPath: string,
    newPath: string,
  ): Promise<Result<void>> {
    try {
      const result = await invoke<{ ok: boolean; error?: FileSystemError }>(
        "move_file",
        { oldPath, newPath },
      );

      if (result.ok) {
        return { ok: true, value: undefined };
      } else {
        return { ok: false, error: result.error! };
      }
    } catch (error) {
      return { ok: false, error: classifyInvokeError(oldPath, error) };
    }
  }

  private async copyFile(from: string, to: string): Promise<Result<void>> {
    try {
      const result = await invoke<{ ok: boolean; error?: FileSystemError }>(
        "copy_file",
        { from, to },
      );

      if (result.ok) {
        return { ok: true, value: undefined };
      } else {
        return { ok: false, error: result.error! };
      }
    } catch (error) {
      return { ok: false, error: classifyInvokeError(from, error) };
    }
  }

  private async writeBinaryFiles(
    files: { path: string; data: Uint8Array }[],
  ): Promise<BatchResult<string>> {
    const result: BatchResult<string> = { succeeded: [], failed: [] };
    await Promise.all(
      files.map(async (f) => {
        try {
          // Raw body; the destination path travels percent-encoded in a
          // header (header values must be ASCII, paths need not be).
          await invoke<string>("write_binary_file", f.data, {
            headers: { "x-notefig-path": encodeURIComponent(f.path) },
          });
          result.succeeded.push(f.path);
        } catch (error) {
          result.failed.push(
            TauriPlatformAdapter.toFileSystemError(f.path, error),
          );
        }
      }),
    );
    return result;
  }

  private async resolveAssetUrl(
    relativePath: string,
    workspacePath: string,
  ): Promise<string> {
    const absolutePath = pathutil.isAbsolute(relativePath)
      ? relativePath
      : pathutil.join(workspacePath, pathutil.fromTreePath(relativePath));
    return convertFileSrc(absolutePath);
  }

  private async exists(
    paths: string[],
  ): Promise<{ path: string; exists: boolean; type?: "file" | "directory" }[]> {
    try {
      const result = await invoke<
        { path: string; exists: boolean; type?: "file" | "directory" }[]
      >("check_exists", { paths });
      return result;
    } catch {
      return paths.map((path) => ({ path, exists: false }));
    }
  }

  private async getMetadata(
    paths: string[],
  ): Promise<BatchResult<FileSystemMetadata>> {
    try {
      // The wire carries epoch millis (fs_ops.rs serializes i64); the
      // adapter owns reviving them into the Dates the interface declares —
      // the browser adapters construct real Dates, and consumers (e.g.
      // pickMostRecentScratchpad) call Date methods on them.
      const result = await invoke<
        BatchResult<
          Omit<FileSystemMetadata, "modifiedAt" | "createdAt"> & {
            modifiedAt: number;
            createdAt: number;
          }
        >
      >("get_metadata", { paths });
      return {
        ...result,
        succeeded: result.succeeded.map((entry) => ({
          ...entry,
          modifiedAt: new Date(entry.modifiedAt),
          createdAt: new Date(entry.createdAt),
        })),
      };
    } catch (error) {
      return {
        succeeded: [],
        failed: paths.map((path) => classifyInvokeError(path, error)),
      };
    }
  }

  private async startWatchingMetadata(
    paths: string[],
    watchId: string,
    options?: { ignore?: IgnoreRulesOption },
  ): Promise<void> {
    try {
      await invoke("start_watching_metadata", {
        paths,
        watchId,
        ...ignoreArgs(options?.ignore),
      });
    } catch (error) {
      console.error("Failed to start watching metadata:", error);
      throw error;
    }
  }

  private async startWatchingContent(
    paths: string[],
    watchId: string,
  ): Promise<void> {
    try {
      await invoke("start_watching_content", { paths, watchId });
    } catch (error) {
      console.error("Failed to start watching content:", error);
      throw error;
    }
  }

  private async stopWatching(watchId: string): Promise<void> {
    try {
      await invoke("stop_watching", { watchId });
    } catch (error) {
      // Silently handle errors - watcher may not exist due to race conditions
      // This is expected during cleanup when watchers haven't fully initialized
    }
  }

  /** Total across both registries — drives the native subscribe/unsubscribe. */
  private listenerCount(): number {
    return this.uiListeners.size + this.fsListeners.size;
  }

  private addEventListener(callback: PlatformEventListener): () => void {
    this.uiListeners.add(callback);

    if (this.listenerCount() === 1) {
      this.setupListeners();
    }

    return () => {
      this.removeEventListener(callback);
    };
  }

  private removeEventListener(callback: PlatformEventListener): void {
    this.uiListeners.delete(callback);

    if (this.listenerCount() === 0) {
      this.cleanupListeners();
    }
  }

  private onFsEvent(listener: FsChangeListener): () => void {
    this.fsListeners.add(listener);

    if (this.listenerCount() === 1) {
      this.setupListeners();
    }

    return () => {
      this.fsListeners.delete(listener);

      if (this.listenerCount() === 0) {
        this.cleanupListeners();
      }
    };
  }

  private emitUi(event: PlatformEvent): void {
    this.uiListeners.forEach((callback) => callback(event));
  }

  private setupListeners(): void {
    const themeUnlisten = listen("theme-changed", (event) => {
      const theme = event.payload as any;
      this.emitUi({ type: "theme-changed", payload: theme });
    });
    this.unlistenFns.push(themeUnlisten);

    const folderUnlisten = listen("folder-selected", (event) => {
      const folderPath = event.payload as string;
      this.emitUi({ type: "folder-selected", payload: folderPath });
    });
    this.unlistenFns.push(folderUnlisten);

    const metadataUnlisten = listen("fs-metadata-changed", (event) => {
      const payload = event.payload as MetadataChangeEvent;
      this.fsListeners.forEach((listener) => {
        listener({ type: "fs-metadata-changed", payload });
      });
    });
    this.unlistenFns.push(metadataUnlisten);

    const contentUnlisten = listen("fs-content-changed", (event) => {
      const payload = event.payload as ContentChangeEvent;
      this.fsListeners.forEach((listener) => {
        listener({ type: "fs-content-changed", payload });
      });
    });
    this.unlistenFns.push(contentUnlisten);

    const zoomUnlisten = listen("zoom-changed", (event) => {
      const zoom = event.payload as number;
      this.emitUi({ type: "zoom-changed", payload: zoom });
    });
    this.unlistenFns.push(zoomUnlisten);

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "drop") {
          this.emitUi({
            type: "file-dropped",
            payload: (event.payload as any as { paths: string[] }).paths,
          });
        }
      })
      .then((unlisten) => this.unlistenFns.push(Promise.resolve(unlisten)));
  }

  private publishAppStatus(status: AppStatus): void {
    this.appStatusActivations = appStatusActivations(status);
    // Subscribed once, for the life of the process: the status is
    // published for as long as the app runs.
    this.appStatusUnlisten ??= listen<string>("app-status-activated", (event) => {
      this.appStatusActivations.get(event.payload)?.();
    });
    const wire = appStatusWire(status);
    const serialized = JSON.stringify(wire);
    if (serialized === this.lastAppStatusWire) return;
    this.lastAppStatusWire = serialized;
    invoke("publish_app_status", { status: wire }).catch((error) => {
      console.error("Failed to publish app status:", error);
    });
  }

  /** Rust holds a quit only while something here has a goodbye to say
   *  (quit.rs); this exits once every one is said. */
  private onQuit(prepare: () => Promise<void>): () => void {
    this.quitUnlisten ??= listen("quit-requested", async () => {
      await Promise.allSettled([...this.quitPreparations].map((run) => run()));
      const { exit } = await import("@tauri-apps/plugin-process");
      await exit(0);
    });
    const hold = (on: boolean) => void invoke("hold_quit", { hold: on }).catch(() => {});
    this.quitPreparations.add(prepare);
    if (this.quitPreparations.size === 1) hold(true);
    return () => {
      if (this.quitPreparations.delete(prepare) && this.quitPreparations.size === 0) hold(false);
    };
  }

  private async toggleFullscreen(): Promise<void> {
    const window = getCurrentWindow();
    const isFullscreen = await window.isFullscreen();
    await window.setFullscreen(!isFullscreen);
  }

  private async searchContent(
    directory: string,
    options: SearchOptions,
  ): Promise<SearchMatch[]> {
    // Wire format from search.rs. The engine reports raw-file coordinates
    // (that's what a text search is), but they don't cross the adapter
    // surface — the editor can't use them (see SearchTarget).
    type WireMatch = {
      location: { filePath: string };
      content: { matchText: string; lineContent: string };
    };
    const wire = await invoke<WireMatch[]>("search_content", {
      directory,
      query: options.query,
      useRegex: options.useRegex ?? false,
      caseSensitive: options.caseSensitive ?? false,
      filePattern: options.filePattern ?? null,
      fileIncludes: options.fileIncludes ?? null,
      maxResults: options.maxResults ?? 1000,
      ...ignoreArgs(options.ignore),
    });

    // Per-file occurrence counter, keyed by the exact matched text;
    // matches arrive in file order.
    const occurrenceCounts = new Map<string, number>();
    return wire.map((m) => {
      const key = `${m.location.filePath}\u0000${m.content.matchText}`;
      const occurrence = occurrenceCounts.get(key) ?? 0;
      occurrenceCounts.set(key, occurrence + 1);
      return {
        filePath: m.location.filePath,
        matchText: m.content.matchText,
        lineText: m.content.lineContent,
        occurrence,
      };
    });
  }

  private createAgentTransport(spec: {
    taskId: string;
    harness: HarnessDefinition;
    workspacePath: string;
    extraEnv?: Record<string, string>;
  }): AgentTransport {
    // Templating + cwd default are the harness definition's own business
    // (resolveHarnessSpawn) — this adapter just hands them to the process.
    const spawn = resolveHarnessSpawn(spec.harness, spec.workspacePath);
    return new TauriStdioTransport({
      procId: spec.taskId,
      program: spec.harness.command,
      args: spawn.args,
      cwd: spawn.cwd,
      env: { ...spec.harness.env, ...spec.extraEnv },
    });
  }

  private createMcpEndpoint(spec: { taskId: string }): McpEndpoint {
    return new TauriMcpTransport(spec.taskId);
  }

  private async runShellCommand(
    script: string,
  ): Promise<{ stdout: string; exitCode: number }> {
    const result = await invoke<
      | { ok: true; value: { stdout: string; exitCode: number | null } }
      | { ok: false; error: { message: string } }
    >("run_shell_command", { script });
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    return {
      stdout: result.value.stdout,
      exitCode: result.value.exitCode ?? -1,
    };
  }

  private createUpdater(): PlatformUpdater {
    let pendingUpdate: Awaited<
      ReturnType<Awaited<typeof import("@tauri-apps/plugin-updater")>["check"]>
    > = null;

    return {
      check: async () => {
        try {
          const { check } = await import("@tauri-apps/plugin-updater");
          const update = await check();

          if (!update) {
            pendingUpdate = null;
            return {
              status: "up-to-date",
              flow: "download-restart",
            };
          }

          pendingUpdate = update;

          return {
            status: "available",
            flow: "download-restart",
            version: update.version,
            body: update.body ?? undefined,
          };
        } catch (error) {
          return {
            status: "error",
            error:
              error instanceof Error ? error.message : "UPDATE_CHECK_FAILED",
          };
        }
      },
      apply: async function* () {
        if (!pendingUpdate) {
          yield {
            status: "error",
            error: "NO_PENDING_UPDATE",
          };
          return;
        }

        let total: number | null = null;

        yield {
          status: "downloading",
          downloaded: 0,
          total: null,
        };

        try {
          await pendingUpdate.downloadAndInstall((event) => {
            if (event.event === "Started") {
              total = event.data.contentLength ?? null;
            }
          });

          pendingUpdate = null;

          if (total !== null) {
            yield {
              status: "downloading",
              downloaded: total,
              total,
            };
          }

          yield {
            status: "ready",
          };
        } catch (error) {
          yield {
            status: "error",
            error:
              error instanceof Error ? error.message : "UPDATE_DOWNLOAD_FAILED",
          };
        }
      },
      restart: async () => {
        try {
          const { relaunch } = await import("@tauri-apps/plugin-process");
          await relaunch();
          return { status: "restarted" };
        } catch (error) {
          return {
            status: "error",
            error: error instanceof Error ? error.message : "RELAUNCH_FAILED",
          };
        }
      },
    };
  }

  private cleanupListeners(): void {
    this.unlistenFns.forEach((unlistenPromise) => {
      unlistenPromise.then((unlisten) => unlisten());
    });
    this.unlistenFns = [];
  }
}
