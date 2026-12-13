/**
 * Tabs entity — the dockable tab layout, its id conventions, and the handle
 * over one open tab.
 *
 * The layout itself is the `layout` module (`modules/layout/layout.ts`); this one
 * owns what happens to tabs in it:
 *   - `tabsModule` — `core.tabs`: open, select, focus, close, reveal a
 *     location in and rename a tab, and which tab is active. The only way
 *     the app changes tabs; the rename-open-tab bookkeeping is its state;
 *   - the open-tabs cross-entity join (`useWorkspaceTabs`);
 *   - `tab(tabId)` — the handle: the controls every tab type has, plus
 *     `.editor` on a file tab and `.agent` on an agent tab for the ones only
 *     that kind has;
 *   - re-exports of the two leaves it is the public face of: the pure layout
 *     codec (`utils/layout-codec`, shared with the crash-fallback debug
 *     panel) and the tab-id scheme (`tabs/tab-id`).
 */
import { defineModule } from "@notefig/core";
import type { LayoutNode } from "@/components/dockable";
import {
  LAYOUT_PARAM,
  parseLayout,
  extractTabIds,
  findLayoutSelectedTab,
} from "@/utils/layout-codec";
import {
  findFirstWindow,
  findWindowById,
  findWindowContainingTab,
  openFileInLayout,
  removeTabFromLayout,
  renameTabInLayout,
  selectTabInLayout,
  type OpenFileIntent,
} from "@/utils/dockable-layout";
import type { LayoutApi } from "@/modules/layout";
import type { FocusTiming } from "@/utils/focus-arbiter";
import {
  AGENT_TAB_PREFIX,
  RELEASE_NOTES_TAB_ID,
  agentTabId,
  agentTaskIdFromTabId,
  isAgentTabId,
  fileTabPath,
  isFileTabId,
  isReleaseNotesTabId,
  parseTabId,
  tabKind,
  type TabKind,
  type TabRef,
} from "@/modules/tabs/tab-id";
import {
  disposeTab,
  focusTab,
  getTabController,
  getTabSelectedText,
  grantTabFocusHandoff,
  isTabFocusable,
  requestTabFocus,
  revealTabMatch,
  searchTab,
  setActiveTab,
  type TabSearchMatch,
  type TabSearchOptions,
} from "@/modules/tabs/tab-controllers";
// Sibling entities — only referenced inside function bodies (cycle rule).
import {
  canOpenFile,
  type EditorHandle,
  type EditorsApi,
  type EditorTarget,
} from "@/modules/editors";
import type { DocumentsApi } from "@/modules/documents";
import type { AgentsApi, AgentTaskHandle } from "@/modules/agents/agents";
import { type FileMove, type WorkspaceFiles } from "@/modules/files";
import {
  flushDocumentSync,
  retargetDocumentSync,
  whenDocumentSyncClean,
} from "@/utils/markdown-conversion";
import { layoutModule } from "@/modules/layout";
import { editorsModule } from "@/modules/editors";
import { documentsModule } from "@/modules/documents";
import { agentStoreModule } from "@/modules/agents/agent-collections";
import { mostRecentlyFocused, workspacesModule, type WorkspaceRegistry } from "@/modules/workspaces";
import { workspaceKey } from "@/utils/path";

// ---------------------------------------------------------------------------
// Public re-exports: the layout codec and the tab-id scheme.
// ---------------------------------------------------------------------------

export {
  LAYOUT_PARAM,
  parseLayout,
  extractTabIds,
  findLayoutSelectedTab,
  AGENT_TAB_PREFIX,
  RELEASE_NOTES_TAB_ID,
  agentTabId,
  agentTaskIdFromTabId,
  isAgentTabId,
  fileTabPath,
  isFileTabId,
  isReleaseNotesTabId,
  parseTabId,
  tabKind,
};
export type { TabKind, TabRef, TabSearchMatch };

// ---------------------------------------------------------------------------
// The tab handle — general controls flat, type-specific ones behind `.editor`
// / `.agent`. Handles are re-resolved on every call and never cache state.
// ---------------------------------------------------------------------------

/** What every tab can do, whatever it contains. */
interface TabHandleBase {
  readonly tabId: string;
  /** Whether the tab's surface is live (mounted / instantiated). */
  isMounted(): boolean;
  isFocusable(): boolean;
  /** Move keyboard focus into the tab. Returns whether focus landed. */
  focus(): boolean;
  /** Text the user has selected inside the tab, if any. */
  selectedText(): string | undefined;
  /** Find-in-tab: occurrences of `query` in this tab's own content. */
  search(query: string, options?: TabSearchOptions): Promise<TabSearchMatch[]>;
  /** Scroll a match from `search` into view; resolves whether it moved. */
  revealMatch(match: TabSearchMatch): Promise<boolean>;
}

export interface FileTabHandle extends TabHandleBase {
  readonly kind: "file";
  readonly path: string;
  /** The document controls only a file tab has (dirty state, markdown). */
  readonly editor: EditorHandle;
}

export interface AgentTabHandle extends TabHandleBase {
  readonly kind: "agent";
  readonly taskId: string;
  /** The session controls only an agent tab has (prompt, cancel, auth). */
  readonly agent: AgentTaskHandle;
}

export interface ReleaseNotesTabHandle extends TabHandleBase {
  readonly kind: "release-notes";
}

export type TabHandle = FileTabHandle | AgentTabHandle | ReleaseNotesTabHandle;

/**
 * The handle over one open tab, whether or not it is currently mounted (an
 * unmounted tab reports `isMounted() === false` and its controls no-op).
 * A file tab's half comes from `editors` (`core.editors`), an agent tab's
 * from `agents` (`core.agents`).
 */
export function tab(
  tabId: string,
  {
    agents,
    editors,
  }: { agents: Pick<AgentsApi, "task">; editors: Pick<EditorsApi, "get"> },
): TabHandle {
  const base: TabHandleBase = {
    tabId,
    isMounted: () => getTabController(tabId) !== undefined,
    isFocusable: () => isTabFocusable(tabId),
    focus: () => focusTab(tabId),
    selectedText: () => getTabSelectedText(tabId),
    search: (query, options) => searchTab(tabId, query, options),
    revealMatch: (match) => revealTabMatch(tabId, match),
  };

  const ref = parseTabId(tabId);
  switch (ref.kind) {
    case "file":
      return {
        ...base,
        kind: "file",
        path: ref.path,
        editor: editors.get(ref.path),
      };
    case "agent":
      return {
        ...base,
        kind: "agent",
        taskId: ref.taskId,
        agent: agents.task(ref.taskId),
      };
    case "release-notes":
      return { ...base, kind: "release-notes" };
  }
}

// ---------------------------------------------------------------------------
// core.tabs — the one way the app changes tabs.
// ---------------------------------------------------------------------------

type DockWindow = NonNullable<ReturnType<typeof findFirstWindow>>;

export interface OpenTabOptions {
  /** "replace" swaps out the target window's selected tab (default). */
  intent?: OpenFileIntent;
  /** Defaults to the active window. */
  targetWindowId?: string;
  /**
   * When the tab is already open in another window than `targetWindowId`,
   * move it there instead of selecting it in place. Only explicit placement
   * gestures (a drop onto a window) set this.
   */
  moveIfOpen?: boolean;
  /**
   * The gesture opened this tab as the thing to type into next (a created
   * file whose tree field is still open): its next focus claim may take
   * focus out of a live text entry. One-shot.
   */
  handoff?: boolean;
  /**
   * Change other search params in the same navigation, for a write that
   * must land atomically with the open (closing the settings modal as a
   * tab opens from it).
   */
  params?: (params: URLSearchParams) => void;
}

export interface TabFocusRequest {
  /**
   * "now" (default) focuses synchronously and reports whether it landed.
   * The arbiter's timings file an intent instead ("when-mounted" keeps it
   * until the tab's surface is up) and return false.
   */
  when?: "now" | FocusTiming;
  /** An explicit user hand-off; ambient claims never steal focus. */
  steal?: boolean;
  reason?: string;
}

export interface TabsApi {
  /**
   * Open a tab, or select it if it is open. Returns false for a file the
   * editor cannot open. A tab the open replaces is disposed.
   */
  open(tabId: string, options?: OpenTabOptions): boolean;
  /**
   * Open (or select) an agent session's chat tab. A new tab unless the
   * caller passes the user's gesture (`openIntentOf`): a session the app
   * opens on its own (one just started) never replaces the tab in view,
   * while a session row or link the user clicks opens like a file does.
   */
  openAgent(taskId: string, options?: Pick<OpenTabOptions, "intent">): void;
  /** Make an open tab its window's selected tab. */
  select(tabId: string): void;
  /** Move keyboard focus into a tab. */
  focus(tabId: string, request?: TabFocusRequest): boolean;
  close(tabId: string): void;
  /**
   * Open the file as a tab (or select it) and move its editor to `target`
   * once it is mounted. False when the file cannot be opened or the
   * location is not found.
   */
  reveal(
    filePath: string,
    target: EditorTarget,
    options?: OpenTabOptions,
  ): Promise<boolean>;
  /** Swap a tab id in place, without disposing (rename-open-tab flow). */
  rename(oldId: string, newId: string): void;
  /**
   * Rename/move an OPEN file tab by closing and reopening it in place: the
   * editor is disposed, the file moved once the save pipeline drains, and
   * the tab id swapped in the layout without leaving its window slot. The
   * editor remounts at the new path (undo history and caret are not
   * preserved — accepted for an explicit rename/promote gesture). Throws if
   * the move fails; the tab is left intact at the old path in that case.
   */
  renameOpenFile(options: {
    /** The files of the workspace that holds the file. */
    files: Pick<WorkspaceFiles, "file">;
    oldPath: string;
    newPath: string;
  }): Promise<void>;
  /**
   * Files moved by something other than `renameOpenFile` — an agent's
   * `mv` the watcher saw, another app: a tab open on a moved path follows
   * its file the way a rename does (edits still being saved land at the
   * new path, then the editor remounts there), instead of closing on a
   * path that no longer exists. Moves `renameOpenFile` is making are its
   * own. Resolves once every tab has followed.
   */
  followMoves(moves: readonly FileMove[]): Promise<void>;
  /**
   * Tab ids mid-rename (old → new). Between the collection row re-key and
   * the layout id-swap commit, the layout briefly holds an id with no
   * backing row; the stale-tab pruning must not close it. An entry ends
   * from state truth — once the layout no longer holds the old id.
   */
  renaming(): ReadonlyMap<string, string>;
  /** Take a layout the dock produced (drag, close), disposing removed tabs. */
  applyLayout(next: LayoutNode[]): void;
  /** The selected tab of the active window. */
  activeTabId(): string | null;
  activeWindowId(): string | null;
  /** The active window's tabs, in order. */
  activeWindowTabs(): string[];
  /**
   * Bring another window forward and focus its selected tab: the next or
   * previous one in the dock, or the nearest one on screen in a direction.
   */
  focusWindow(to: WindowStep): void;
  /** Called when the layout or the focused window changes. */
  subscribe(listener: () => void): () => void;
}

declare module "@notefig/core" {
  interface CoreModules {
    tabs: TabsApi;
    focusedWindow: FocusedWindow;
  }
}

const WINDOW_ID_ATTRIBUTE = "data-dockable-window-id";

export type WindowStep = "next" | "prev" | "up" | "down" | "left" | "right";

type Direction = Exclude<WindowStep, "next" | "prev">;
type PlacedWindow = { id: string; rect: DOMRect };

/** How far `rect` lies past `from` towards `to`, and how much of their
 *  span across that direction they share. */
function separation(from: DOMRect, rect: DOMRect, to: Direction) {
  const gap = {
    up: from.top - rect.bottom,
    down: rect.top - from.bottom,
    left: from.left - rect.right,
    right: rect.left - from.right,
  }[to];
  const overlap =
    to === "left" || to === "right"
      ? Math.min(from.bottom, rect.bottom) - Math.max(from.top, rect.top)
      : Math.min(from.right, rect.right) - Math.max(from.left, rect.left);
  return { gap, overlap };
}

/** The nearest window past `from`'s edge towards `to` that shares some of
 *  its span, so up and down never jump sideways. */
function nearestToward(
  from: DOMRect,
  windows: PlacedWindow[],
  to: Direction,
): string | null {
  let best: { id: string; gap: number } | null = null;
  for (const { id, rect } of windows) {
    const { gap, overlap } = separation(from, rect, to);
    if (gap < -1 || overlap <= 0) continue;
    if (!best || gap < best.gap) best = { id, gap };
  }
  return best?.id ?? null;
}

/** The window `to` steps to from `fromId`, read off the rendered dock. */
function windowAt(fromId: string, to: WindowStep): string | null {
  const windows = [
    ...document.querySelectorAll<HTMLElement>(`[${WINDOW_ID_ATTRIBUTE}]`),
  ].map((element) => ({
    id: element.dataset.dockableWindowId ?? "",
    rect: element.getBoundingClientRect(),
  }));
  const index = windows.findIndex((window) => window.id === fromId);
  if (index === -1 || windows.length < 2) return null;
  if (to === "next" || to === "prev") {
    const step = to === "next" ? 1 : -1;
    return windows[(index + step + windows.length) % windows.length].id;
  }
  return nearestToward(windows[index].rect, windows, to);
}

function windowIdOf(element: Element | null): string | null {
  return (
    element?.closest<HTMLElement>(`[${WINDOW_ID_ATTRIBUTE}]`)?.dataset
      .dockableWindowId ?? null
  );
}

/**
 * The dock window in front: the one that last held focus, or whose tab was
 * last opened or selected — kept after focus leaves the dock.
 */
export interface FocusedWindow {
  get(): string | null;
  /** Bring a window forward. */
  set(windowId: string): void;
  subscribe(listener: () => void): () => void;
  /** Follow focus in the document; returns the stop. */
  track(): () => void;
}

function createFocusedWindow(): FocusedWindow {
  let windowId: string | null = null;
  const listeners = new Set<() => void>();
  const focusedWindow: FocusedWindow = {
    get: () => windowId,
    set(next) {
      if (next === windowId) return;
      windowId = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    track(): () => void {
      const onFocusIn = (event: FocusEvent) => {
        const next = windowIdOf(event.target as Element | null);
        if (next) focusedWindow.set(next);
      };
      document.addEventListener("focusin", onFocusIn);
      return () => document.removeEventListener("focusin", onFocusIn);
    },
  };
  return focusedWindow;
}

/** What tabs are built from. */
export interface TabsDeps {
  layout: LayoutApi;
  focusedWindow: Pick<FocusedWindow, "get" | "set" | "subscribe">;
  /** The editor's format gate. */
  canOpenFile: (path: string) => boolean;
  editors: Pick<EditorsApi, "goTo" | "markdownEditor">;
  /** Writes in flight on a path being renamed, and where they land after. */
  documents: Pick<DocumentsApi, "whenWritesSettled" | "beginMove">;
}

export function createTabs({
  layout,
  focusedWindow,
  canOpenFile,
  editors,
  documents,
}: TabsDeps): TabsApi {
  const renaming = new Map<string, string>();
  /** Tabs following a file `followMoves` saw move (old id → where the file
   *  is now), while their saves drain. */
  const following = new Map<string, string>();
  /** Watching the layout for the moment a renamed-away id leaves it; only
   *  while a rename is pending. */
  let stopWatchingRenames: (() => void) | null = null;
  const endSettledRenames = () => {
    const ids = layout.openTabIds();
    for (const oldId of renaming.keys()) {
      if (!ids.includes(oldId)) renaming.delete(oldId);
    }
    if (renaming.size === 0 && stopWatchingRenames) {
      stopWatchingRenames();
      stopWatchingRenames = null;
    }
  };
  const beginRename = (oldId: string, newId: string) => {
    renaming.set(oldId, newId);
    stopWatchingRenames ??= layout.subscribe(endSettledRenames);
  };
  const endRename = (oldId: string) => {
    renaming.delete(oldId);
    endSettledRenames();
  };

  /** The window brought forward last (by focus, or by opening/selecting
   *  one of its tabs), then the window holding focus, then the layout's
   *  selection, then the first window. The remembered window leads: it
   *  follows every focusin, so it is never behind DOM focus — but an
   *  explicit open or select moves it while focus stays put (a link opened
   *  from one pane into a file already open in another). */
  const activeWindow = (): DockWindow | null => {
    const current = layout.read();
    const remembered = focusedWindow.get();
    if (remembered) {
      const window = findWindowById(current, remembered);
      if (window) return window;
    }
    const focusedNow = windowIdOf(document.activeElement);
    if (focusedNow) {
      const window = findWindowById(current, focusedNow);
      if (window) return window;
    }
    const selected = layout.selectedTabId();
    if (selected) {
      const window = current.find(
        (node) => "selected" in node && node.selected === selected,
      );
      if (window && "selected" in window) return window as DockWindow;
    }
    return findFirstWindow(current);
  };

  /** Opening or selecting a tab is going to it: whichever window it is in
   *  — a session's chat may live in a window the user split off — comes
   *  forward, so the tab in front is the one the user just went to. */
  const bringForward = (tabId: string) => {
    const window = findWindowContainingTab(layout.read(), tabId);
    if (window) focusedWindow.set(window.id);
  };

  const tabs: TabsApi = {
    open(tabId, options = {}) {
      // Only file tabs are gated on the editor's format support; the other
      // tab kinds carry their own content.
      if (tabKind(tabId) === "file" && !canOpenFile(tabId)) return false;
      const targetWindowId =
        options.targetWindowId ?? activeWindow()?.id ?? undefined;
      layout.update(
        (current) => {
          const next = openFileInLayout(current, {
            tabId,
            intent: options.intent ?? "replace",
            targetWindowId,
            moveIfOpen: options.moveIfOpen,
          });
          // "replace" drops the target window's selected tab, and a tab that
          // leaves the layout must be disposed. disposeTab is idempotent.
          const nextIds = extractTabIds(next);
          for (const id of extractTabIds(current)) {
            if (!nextIds.includes(id)) disposeTab(id);
          }
          return next;
        },
        { params: options.params },
      );
      bringForward(tabId);
      if (options.handoff) grantTabFocusHandoff(tabId);
      return true;
    },
    openAgent(taskId, options = {}) {
      tabs.open(agentTabId(taskId), { intent: options.intent ?? "new-tab" });
    },
    select(tabId) {
      if (!layout.openTabIds().includes(tabId)) return;
      layout.update((current) => selectTabInLayout(current, tabId));
      bringForward(tabId);
    },
    focus(tabId, request = {}) {
      const when = request.when ?? "now";
      if (when === "now") return focusTab(tabId);
      requestTabFocus(tabId, {
        when,
        reason: request.reason,
        steal: request.steal,
      });
      return false;
    },
    close(tabId) {
      if (!layout.openTabIds().includes(tabId)) return;
      disposeTab(tabId);
      layout.update((current) => removeTabFromLayout(current, tabId));
    },
    async reveal(filePath, target, options) {
      if (!tabs.open(filePath, options)) return false;
      return editors.goTo(filePath, target);
    },
    rename(oldId, newId) {
      layout.update((current) => renameTabInLayout(current, oldId, newId));
    },
    async renameOpenFile({ files, oldPath, newPath }) {
      // One rename per source path at a time: the coordination entries are
      // keyed by oldPath, so a second overlapping call would overwrite the
      // first's, and whichever fails would clear the other's write redirect
      // and stale-prune guard mid-swap.
      if (renaming.has(oldPath)) {
        throw new Error(`A rename of "${oldPath}" is already in progress`);
      }
      beginRename(oldPath, newPath);
      const move = documents.beginMove(oldPath);
      // Freeze the editor for the duration: an edit landing after the drain
      // would schedule a save against the old path and resurrect it
      // post-move. The editor stays alive (read-only) until the move
      // succeeds, so a failed move leaves the tab fully intact.
      const liveEditor = editors.markdownEditor(oldPath);
      liveEditor?.setEditable(false);
      try {
        flushDocumentSync(oldPath);
        await whenDocumentSyncClean(oldPath);
        // Writes that passed the redirect check before this rename began
        // are tracked in flight — drain them too before moving the file.
        await documents.whenWritesSettled(oldPath);
        await files.file(oldPath).rename(newPath);
      } catch (error) {
        if (liveEditor && !liveEditor.isDestroyed) liveEditor.setEditable(true);
        move.settle(oldPath);
        endRename(oldPath);
        throw error;
      }
      move.settle(newPath);
      disposeTab(oldPath);
      tabs.rename(oldPath, newPath);
      // The guard clears from state truth, not a timer: the layout
      // subscription ends the rename once the layout no longer holds the
      // old id (swap committed or tab closed). A timer raced the
      // URL-driven layout commit — a prune render holding the pre-swap
      // layout could clobber the swap.
    },
    async followMoves(moves) {
      const open = layout.openTabIds();
      const started: string[] = [];
      for (const { from, to } of moves) {
        // Moved again while an earlier follow drains its saves: that follow
        // ends at the newest path.
        const chained = [...following].find(([, target]) => target === from)?.[0];
        if (chained !== undefined) {
          following.set(chained, to);
          beginRename(chained, to);
          retargetDocumentSync(chained, to);
          continue;
        }
        if (!open.includes(from) || renaming.has(from)) continue;
        // Saves still in its pipeline land where the file went, whether the
        // tab follows or not: the old path is never written again.
        retargetDocumentSync(from, to);
        // A move onto a path already open in a tab isn't followed: the old
        // tab closes as any tab on a vanished path does.
        if (open.includes(to)) continue;
        // Held against the stale-tab pruning before anything awaits: the
        // old path's row goes as soon as this returns.
        following.set(from, to);
        beginRename(from, to);
        started.push(from);
      }
      await Promise.all(
        started.map(async (from) => {
          try {
            // Frozen until it remounts, as a rename freezes it: an edit
            // after the flush would be lost with the editor.
            editors.markdownEditor(from)?.setEditable(false);
            flushDocumentSync(from);
            await whenDocumentSyncClean(from);
            disposeTab(from);
            tabs.rename(from, following.get(from)!);
          } catch (error) {
            const editor = editors.markdownEditor(from);
            if (editor && !editor.isDestroyed) editor.setEditable(true);
            endRename(from);
            throw error;
          } finally {
            following.delete(from);
          }
        }),
      );
    },
    renaming: () => renaming,
    applyLayout(next) {
      const nextIds = extractTabIds(next);
      for (const id of layout.openTabIds()) {
        if (!nextIds.includes(id)) disposeTab(id);
      }
      layout.update(next);
    },
    activeTabId: () => activeWindow()?.selected ?? layout.selectedTabId(),
    activeWindowId: () => activeWindow()?.id ?? null,
    activeWindowTabs: () => activeWindow()?.children ?? [],
    focusWindow(to) {
      const current = activeWindow();
      const targetId = current && windowAt(current.id, to);
      const target = targetId && findWindowById(layout.read(), targetId);
      if (!target) return;
      focusedWindow.set(target.id);
      if (!target.selected) return;
      // The arbiter only focuses the active tab; tell it before asking.
      setActiveTab(target.selected);
      // A pane switch is an explicit gesture: it may take focus from text.
      tabs.focus(target.selected, {
        when: "immediate",
        reason: "pane-navigation",
        steal: true,
      });
    },
    subscribe(listener) {
      const offLayout = layout.subscribe(listener);
      const offFocus = focusedWindow.subscribe(listener);
      return () => {
        offLayout();
        offFocus();
      };
    },
  };
  return tabs;
}

/** The dock window that last held focus, tracked from boot. */
export const focusedWindowModule = defineModule({
  name: "focusedWindow",
  register: () => createFocusedWindow(),
  boot: (focusedWindow) => focusedWindow.track(),
});

/** The open workspace a tab belongs to: its file's, or its agent's. */
function workspaceOfTab(
  tabId: string,
  registry: Pick<WorkspaceRegistry, "workspaceOf" | "isOpen">,
  tasks: { get(taskId: string): { workspacePath: string } | undefined },
): string | null {
  const ref = parseTabId(tabId);
  if (ref.kind === "file") return registry.workspaceOf(ref.path);
  const workspace = ref.kind === "agent" ? tasks.get(ref.taskId)?.workspacePath : undefined;
  return workspace && registry.isOpen(workspace) ? workspace : null;
}

/**
 * The focused workspace follows the tab in front (MET-290), so the sidebar
 * and the status bar never disagree about which workspace they show. Only
 * a change of tab moves it: a workspace picked in the rail stays focused
 * until another tab is. Starts once the open set and the agent tasks are
 * loaded, so a restored tab finds its workspace.
 */
export function followActiveTab(
  tabs: Pick<TabsApi, "activeTabId" | "subscribe">,
  registry: Pick<WorkspaceRegistry, "collection" | "whenReady" | "workspaceOf" | "isOpen">,
  tasks: { get(taskId: string): { workspacePath: string } | undefined; preload(): Promise<void> },
  focus: (workspacePath: string) => Promise<void>,
): () => void {
  let shown: string | null = null;
  // Focuses under way, and when a later tab joined one: core folds a
  // second focus of a workspace into the first, so it records nothing
  // newer than a focus elsewhere in between (B, A, B). That later tab asks
  // again once the first is done, unless a focus landed after it asked (a
  // choice in the rail), which stands.
  const underWay = new Set<string>();
  const joined = new Map<string, number>();
  const follow = (askedAt?: number) => {
    const active = tabs.activeTabId();
    if (active === shown && askedAt === undefined) return;
    shown = active;
    const workspace = active && workspaceOfTab(active, registry, tasks);
    const focused = mostRecentlyFocused(registry.collection.values());
    if (!workspace || (focused && workspaceKey(focused.path) === workspaceKey(workspace))) return;
    if (askedAt !== undefined && focused && focused.focusedAt > askedAt) return;
    const key = workspaceKey(workspace);
    if (underWay.has(key)) {
      joined.set(key, Date.now());
      return;
    }
    underWay.add(key);
    focus(workspace)
      .catch((error: unknown) => console.error(`Couldn't focus ${workspace}:`, error))
      .finally(() => {
        underWay.delete(key);
        const asked = joined.get(key);
        joined.delete(key);
        if (asked !== undefined) follow(asked);
      });
  };
  let off: (() => void) | null = null;
  let stopped = false;
  void Promise.all([registry.whenReady(), tasks.preload()]).then(() => {
    if (stopped) return;
    follow();
    off = tabs.subscribe(() => follow());
  });
  return () => {
    stopped = true;
    off?.();
  };
}

export const tabsModule = defineModule({
  name: "tabs",
  needs: [layoutModule, editorsModule, documentsModule, focusedWindowModule, workspacesModule, agentStoreModule],
  register: (ctx) =>
    createTabs({
      layout: ctx.use("layout"),
      focusedWindow: ctx.use("focusedWindow"),
      canOpenFile,
      editors: ctx.use("editors"),
      documents: ctx.use("documents"),
    }),
  boot: (tabs, ctx) => {
    const stopFollowing = followActiveTab(
      tabs,
      ctx.use("workspaceRegistry"),
      ctx.use("agentStore").tasks,
      (workspacePath) => ctx.workspaceHandle(workspacePath).focus(),
    );
    const offMoved = ctx.hooks.on("files:moved", ({ moves }) => {
      void tabs.followMoves(moves).catch((error) => {
        console.error("Failed to move a tab with its file:", error);
      });
    });
    return () => {
      stopFollowing();
      offMoved();
    };
  },
});
