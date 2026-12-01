import { FilePlus, FolderOpen, FolderPlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FileTree as TreesFileTree,
  type FileTreeProps as TreesFileTreeProps,
} from "@pierre/trees/react";
// Pierre's set, matching the rows @pierre/trees draws beside this menu.
// The menu's items size them ([&_svg]:size-3.5) and they default to
// `currentcolor`, so nothing is passed at the call sites.
import { IconBin, IconPencil } from "@pierre/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@notefig/ui/context-menu";
import { OpenInNewTabIcon, openIntentOf } from "@notefig/ui/open-intent";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@notefig/ui/alert-dialog";
import { cn } from "@notefig/ui/utils";
import {
  getDirectoryPath,
  getFileName,
  type SortOrder,
  type FileTreeNode,
} from "@/utils/fs";
import type { WorkspaceFiles } from "@/modules/files";
import { PROJECT_CONFIG_REL_PATH } from "@/utils/app-dir";
import { useCore, useWorkspaceModule } from "@notefig/core/react";
import { useLiveQuery } from "@tanstack/react-db";
import type { OpenTabOptions } from "@/modules/tabs";
import { dropZoneProps, tagCurrentDrag } from "@/utils/drag-protocol";
import { path as pathutil, relativeTreePath } from "@/utils/path";
import {
  isProtectedTreePath,
  SCRATCHPADS_REL_PATH,
} from "@/modules/scratchpads";
import { moveIntoFolder } from "@/utils/drop-actions";
import { attachTreeStatHydration } from "./tree-stat-hydration";
import { reveal, revealLabel } from "./reveal-in-folder";
import type { ExpansionMemory } from "@/modules/tree-expansion";
import { resetTree, type WorkspaceTreeModel } from "@/modules/tree-model";

/** Discriminated union representing the file tree's inline-editing state. */
export type FileTreeMode =
  | { type: "idle" }
  | { type: "renaming"; path: string }
  | { type: "creating"; parentPath: string; itemType: "file" | "directory" };

export const FILE_TREE_IDLE: FileTreeMode = { type: "idle" };

/**
 * The sidebar file tree, rendered by @pierre/trees (virtualized, keyboard
 * navigable, ARIA tree in a shadow root).
 *
 * The model itself is the workspace's (`treeModel`, modules/tree-model), and
 * OUTLIVES this component: sidebar view switches and sort changes reattach
 * the cached model instead of rebuilding it, so expansion/scroll/focus
 * survive. All trees option callbacks route through the cache entry's
 * mutable delegate — this component reassigns it every render, so the
 * long-lived model never holds stale component closures.
 *
 * Integration decisions vs. the library defaults:
 * - No in-tree search yet (fast follow) — also keeps DOM focus on rows
 *   instead of the search input's fake-focus scheme.
 * - No git status, no file-type icons.
 * - Mod+click opens in a new tab (our convention); trees' built-in
 *   mod/shift multi-select is intercepted before it reaches the model.
 * - Theming lives in styles.css (`file-tree-container` block) via the
 *   --trees-theme-* slots + color-scheme; row height is computed from the
 *   root font-size so the 1.5x UI-scale baseline holds.
 * - Drag interop: internal moves are trees' native drag; host dragstart
 *   tags the protocol payload so dockable tab bars accept tree rows, and a
 *   host-level protocol dropzone routes image-asset drops (dnd-kit pointer
 *   drags can't see shadow-DOM rows) to the hovered folder by hit-testing
 *   into the shadow root.
 */
interface FileTreeComponentProps {
  selectedFilePath: string | null;
  onFileSelect: (file: FileTreeNode, options?: OpenTabOptions) => void;
  onDelete?: (path: string) => void;
  onRename?: (oldPath: string, newName: string) => void;
  /** Rename/move a file whose tab is open (close-and-reopen primitive). */
  onRenameOpenFile?: (oldPath: string, newPath: string) => Promise<void>;
  onCreate?: (
    parentPath: string,
    name: string,
    type: "file" | "directory",
  ) => void;
  openTabs?: string[];
  basePath: string;
  sortOrder?: SortOrder;
  mode: FileTreeMode;
  onModeChange: (mode: FileTreeMode) => void;
}

/** Row height in rem: text-sm line-height (1.25rem) + py-1 top/bottom. */
const ROW_HEIGHT_REM = 1.75;

export function FileTree(props: FileTreeComponentProps) {
  // The workspace's files, once core has it open (its row can show first).
  const files = useWorkspaceModule(props.basePath, "files");
  const expansion = useWorkspaceModule(props.basePath, "treeExpansion");
  const treeModel = useWorkspaceModule(props.basePath, "treeModel");
  if (!files || !expansion || !treeModel) return null;
  // Remount per workspace: the inner component's transient state (pending
  // delete dialog, hover memo) must not leak across workspaces. The MODEL
  // is cached per workspace either way.
  return (
    <FileTreeInner
      key={props.basePath}
      {...props}
      files={files}
      expansion={expansion}
      treeModel={treeModel}
    />
  );
}

/** A tree row, as its right-click menu sees it (`path` is trees' own). */
type MenuRow = { path: string; kind: "file" | "directory" };

// fallow-ignore-next-line complexity
function FileTreeInner({
  selectedFilePath,
  onFileSelect,
  onDelete,
  onRename,
  onRenameOpenFile,
  onCreate,
  openTabs,
  basePath,
  sortOrder = "name-asc",
  mode,
  onModeChange,
  files,
  expansion,
  treeModel,
}: FileTreeComponentProps & {
  files: WorkspaceFiles;
  expansion: ExpansionMemory;
  treeModel: WorkspaceTreeModel;
}) {
  const { t } = useTranslation();
  const core = useCore();
  const { ui } = core.platform;
  const { metadata } = files.collections;

  const toAbs = useCallback(
    (rel: string) =>
      pathutil.join(basePath, pathutil.fromTreePath(rel.replace(/\/+$/, ""))),
    [basePath],
  );
  const toRel = useCallback(
    (abs: string) => relativeTreePath(basePath, abs) || abs,
    [basePath],
  );

  // The rows themselves, not a projection: a live query over 20k rows is a
  // second collection built row by row on every mount (~90 ms).
  const { data: fileMetadataList = [] } = useLiveQuery(metadata);

  // Trees marks directories with a trailing slash in the input path list.
  // Collapse duplicate slashes defensively: a malformed segment would make
  // trees materialize an empty-named phantom directory. The project's config
  // stays visible to the walkers and the watcher (settings reload from its
  // changes) but isn't a note, so it's left out of the tree.
  const treePaths = useMemo(() => {
    return fileMetadataList
      .filter((entry) => entry.relativePath && entry.relativePath !== PROJECT_CONFIG_REL_PATH)
      .map((entry) => {
        const rel = entry.relativePath!.replace(/\/{2,}/g, "/");
        return entry.type === "directory" ? `${rel}/` : rel;
      });
  }, [fileMetadataList]);

  const selectedFilePathRef = useRef(selectedFilePath);
  selectedFilePathRef.current = selectedFilePath;

  const openTabsRef = useRef(openTabs);
  openTabsRef.current = openTabs;
  // An open FILE renames/moves fine (the close-and-reopen rename walks the
  // tab along), but moving a directory that contains open tabs would orphan
  // them — tab ids are absolute paths — so those stay blocked.
  const containsOpenTab = useCallback((absPath: string) => {
    const tabs = openTabsRef.current ?? [];
    return tabs.some(
      (tab) => tab !== absPath && pathutil.contains(absPath, tab),
    );
  }, []);

  const [pendingDelete, setPendingDelete] = useState<{
    path: string;
    type: "file" | "directory";
  } | null>(null);

  // Row height must agree between the model (virtualization math) and the
  // shadow CSS; both derive from the root font-size so UI scale is honored.
  const [itemHeightPx] = useState(() =>
    Math.round(
      parseFloat(getComputedStyle(document.documentElement).fontSize) *
        ROW_HEIGHT_REM,
    ),
  );

  const entry = useMemo(
    () =>
      treeModel.acquire({
        order: sortOrder,
        itemHeightPx,
        initialSelectedPaths: selectedFilePathRef.current
          ? [
              relativeTreePath(basePath, selectedFilePathRef.current) ||
                selectedFilePathRef.current,
            ]
          : [],
        initialExpandedPaths: expansion.paths(),
        delegate: {
          containsOpenTab: () => false,
          moveFile: () => {},
          renameFile: () => {},
          createEntry: () => {},
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- acquisition
    // inputs are first-creation-only; the delegate below tracks renders.
    [treeModel, itemHeightPx],
  );
  const model = entry.model;

  // The long-lived model calls into the app through this delegate — refresh
  // it every render so it never sees stale props.
  entry.delegate = {
    containsOpenTab,
    moveFile: (fromAbs, destAbs) => {
      // Moving an OPEN file routes through the close-and-reopen rename so
      // the tab follows the file instead of being orphaned.
      const move =
        (openTabsRef.current ?? []).includes(fromAbs) && onRenameOpenFile
          ? onRenameOpenFile(fromAbs, destAbs)
          : files.file(fromAbs).rename(destAbs);
      move.catch((error: unknown) => {
        console.error(`Failed to move ${fromAbs}:`, error);
      });
    },
    renameFile: (oldAbs, newName) => onRename?.(oldAbs, newName),
    createEntry: (parentAbs, name, type) => onCreate?.(parentAbs, name, type),
  };

  // Mutable lookup for the date-modified comparator (the cache's comparator
  // reads sortState at compare time). Filled synchronously: sorts can run
  // during this same render pass.
  entry.sortState.modifiedByRelPath = useMemo(() => {
    const next = new Map<string, number>();
    for (const item of fileMetadataList) {
      if (item.relativePath) {
        next.set(
          item.relativePath.replace(/\/{2,}/g, "/"),
          item.modified ? new Date(item.modified).getTime() : 0,
        );
      }
    }
    return next;
  }, [fileMetadataList]);

  const treePathsRef = useRef(treePaths);
  treePathsRef.current = treePaths;

  // Lazy metadata hydration (MET-99) — see tree-stat-hydration.ts.
  useEffect(
    () => attachTreeStatHydration(model, files, toAbs),
    [model, files, toAbs],
  );

  // Mirror expansion into the module store — see tree-expansion-memory.ts.
  // With the cached model, this feeds sort-switch resets and rebuilds after
  // cache eviction.
  useEffect(() => expansion.attach(model), [model, expansion]);

  // Single-selection semantics: item.select() is additive in trees, so clear
  // the rest whenever we programmatically mirror the active tab.
  const selectOnly = useCallback(
    (rel: string) => {
      for (const selected of model.getSelectedPaths()) {
        if (selected !== rel) model.getItem(selected)?.deselect();
      }
      const item = model.getItem(rel);
      if (item && !item.isSelected()) item.select();
    },
    [model],
  );

  // Sort changes retune the cached model in place (trees only sorts on
  // insert/reset): flip the comparator's mode and reset with the remembered
  // expansion shape.
  useEffect(() => {
    if (entry.sortState.order === sortOrder) return;
    entry.sortState.order = sortOrder;
    resetTree(model, treePathsRef.current, expansion.paths() ?? []);
    if (selectedFilePathRef.current) {
      selectOnly(toRel(selectedFilePathRef.current));
    }
  }, [sortOrder, entry, model, basePath, selectOnly, toRel]);

  // Open files from explicit gestures (click / Enter on a row), NOT from
  // onSelectionChange: the model applies selection as a side effect of
  // startRenaming and programmatic sync, which must not open tabs.
  const openFileAtPath = useCallback(
    (rel: string, options?: OpenTabOptions) => {
      const abs = toAbs(rel);
      if (!options?.intent && abs === selectedFilePathRef.current) return;
      onFileSelect(
        { path: abs, type: "file", contentHash: "", content: "" },
        options,
      );
    },
    [toAbs, onFileSelect],
  );

  const findRowInComposedPath = useCallback((event: Event) => {
    for (const target of event.composedPath()) {
      if (!(target instanceof HTMLElement)) continue;
      const path = target.dataset.itemPath;
      if (path && target.dataset.itemType) {
        return { path, type: target.dataset.itemType };
      }
    }
    return null;
  }, []);

  const handleHostClick = useCallback(
    (event: React.MouseEvent) => {
      const row = findRowInComposedPath(event.nativeEvent);
      if (row?.type === "file") openFileAtPath(row.path);
    },
    [findRowInComposedPath, openFileAtPath],
  );

  // Our convention: Mod+click opens in a new tab. Trees' own convention is
  // mod/shift multi-select — intercept in the capture phase so the modifier
  // click never reaches the model's selection logic.
  // fallow-ignore-next-line complexity
  const handleHostClickCapture = useCallback(
    (event: React.MouseEvent) => {
      if (!(event.metaKey || event.ctrlKey || event.shiftKey)) return;
      const row = findRowInComposedPath(event.nativeEvent);
      if (!row) return;
      event.preventDefault();
      event.stopPropagation();
      if (row.type === "file") {
        openFileAtPath(row.path, { intent: openIntentOf(event) });
      } else {
        const item = model.getItem(row.path);
        if (item && "toggle" in item) item.toggle();
      }
    },
    [findRowInComposedPath, openFileAtPath, model],
  );

  // Hover prefetch, same behavior as the previous tree's per-row mouseenter.
  const lastHoveredRef = useRef<string | null>(null);
  const handleHostMouseOver = useCallback(
    (event: React.MouseEvent) => {
      const row = findRowInComposedPath(event.nativeEvent);
      if (!row || row.type !== "file") return;
      if (lastHoveredRef.current === row.path) return;
      lastHoveredRef.current = row.path;
      files
        .file(toAbs(row.path))
        .prefetch()
        .catch((error: unknown) => {
          console.debug(`Failed to prefetch ${row.path}:`, error);
        });
    },
    [findRowInComposedPath, files, toAbs],
  );

  // Trees' internal drags are native HTML5. Tag them with the protocol
  // payload so protocol dropzones outside the tree (dockable tab bars)
  // accept tree rows; internal tree moves are unaffected.
  const handleHostDragStart = useCallback(
    (event: React.DragEvent) => {
      if (event.defaultPrevented) return;
      const row = findRowInComposedPath(event.nativeEvent);
      if (!row || !event.dataTransfer) return;
      tagCurrentDrag(
        {
          kind: "file",
          path: toAbs(row.path),
          fileType: row.type === "folder" ? "directory" : "file",
          workspaceRoot: basePath,
        },
        event.dataTransfer,
      );
    },
    [findRowInComposedPath, toAbs, basePath],
  );

  // Focus-arbiter parity: the arbiter resolves data-focus-key via
  // document.querySelector, which cannot see into the shadow root. The host
  // carries the key; when the arbiter focuses it, delegate to the first row.
  // document.activeElement stays on the host while focus is inside its
  // shadow tree, so the arbiter's ownership check keeps holding.
  const pendingFirstFocusRef = useRef(false);
  const focusFirstRow = useCallback(() => {
    if (model.getVisibleCount() === 0) {
      // Rows haven't loaded yet (mount-time arbiter intent races the live
      // query); complete the hand-off when the first reconcile lands.
      pendingFirstFocusRef.current = true;
      return;
    }
    pendingFirstFocusRef.current = false;
    model.focusFirstItem();
    requestAnimationFrame(() => {
      const container = model.getFileTreeContainer();
      // A frame is long enough for the hand-off to stop being wanted.
      // Focus may have left the tree altogether (the host stops being the
      // active element), or something inside it may have claimed focus in
      // the meantime — the context menu's Rename focuses its input in
      // exactly this frame, and stealing it back would blur the field,
      // which commits the rename the user never typed. Complete the
      // hand-off only while the host is still holding an empty focus.
      if (!container || document.activeElement !== container) return;
      const shadow = container.shadowRoot;
      if (!shadow || shadow.activeElement) return;
      shadow
        .querySelector<HTMLElement>('[data-type="item"][tabindex="0"]')
        ?.focus({ preventScroll: true });
    });
  }, [model]);

  const handleHostFocus = useCallback(
    (event: React.FocusEvent) => {
      // Focus events from inside the shadow tree retarget to the host, so
      // target === currentTarget even when the user clicked a row. Only
      // delegate when the HOST ITSELF took focus (arbiter hand-off): then
      // nothing inside the shadow root holds focus.
      const host = event.currentTarget as HTMLElement;
      if (host.shadowRoot?.activeElement) return;
      // An in-flight inline rename owns focus next — delegating now would
      // blur its input, and blur commits the rename.
      if (host.shadowRoot?.querySelector("[data-item-rename-input]")) return;
      // Focus falling out of our own light-DOM children (the slotted
      // context menu unmounting) is internal churn, not an arbiter grant.
      if (
        event.relatedTarget instanceof Node &&
        host.contains(event.relatedTarget)
      ) {
        return;
      }
      focusFirstRow();
    },
    [focusFirstRow],
  );

  // Reset the model to the given paths, carrying expansion and selection
  // over. The expansion mirror knows about dirs hidden under collapsed
  // ancestors too, unlike a scan of the visible projection.
  const resetModelPaths = useCallback(
    (paths: string[], extraExpanded: readonly string[] = []) => {
      const expanded = new Set(
        expansion.paths() ??
          model
            .getVisibleRows(0, model.getVisibleCount())
            .filter((row) => row.kind === "directory" && row.isExpanded)
            .map((row) => row.path.replace(/\/+$/, "")),
      );
      for (const path of extraExpanded) expanded.add(path);
      resetTree(model, paths, [...expanded]);
      if (selectedFilePathRef.current) {
        selectOnly(toRel(selectedFilePathRef.current));
      }
    },
    [model, basePath, selectOnly, toRel],
  );

  // Feed the model the way trees is designed to be fed: resetPaths with the
  // full list (the same call the sort effects use) — trees reconciles
  // internally, expansion and selection are re-applied by resetModelPaths.
  // The signature lives on the cache entry so a remount with unchanged data
  // never resets (scroll survives), while watcher writes that land during
  // unmount are picked up on the next mount. (MET-130: the previous
  // hand-rolled add/remove diff kept a knownPaths mirror that went
  // permanently stale whenever its batch threw — deleted files stayed on
  // screen.)
  useEffect(() => {
    const signature = treePaths.slice().sort().join("\n");
    if (signature !== entry.pathsSignature) {
      // Never yank an in-progress inline edit (rename/create): the commit
      // itself writes to the collection, so a fresh tick re-runs this.
      const container = model.getFileTreeContainer();
      if (container?.shadowRoot?.querySelector("[data-item-rename-input]")) {
        return;
      }
      entry.pathsSignature = signature;
      // On the workspace's very first tree the default shape is root-level
      // directories open — merged in explicitly, because the expansion
      // mirror attaches (empty) the moment the tree mounts and so can't be
      // the null-signal.
      const applyDefault = entry.needsDefaultExpansion;
      if (treePaths.length > 0) entry.needsDefaultExpansion = false;
      // The scratchpads row is a flattened .notefig/scratchpads chain (see
      // modules/tree-model) — nested, not a root-level dir, so the root
      // default below misses it. Open it by default anyway (it's a
      // first-class surface, not a buried folder) — but keyed on the row's
      // FIRST APPEARANCE, not folded into the one-shot root default: on a
      // fresh workspace the folder is created at entry time and can arrive
      // ticks after the first paths list, when that default is already
      // spent.
      const hasScratchpadsRow = treePaths.some(
        (p) => p.replace(/\/+$/, "") === SCRATCHPADS_REL_PATH,
      );
      const openScratchpads =
        hasScratchpadsRow && entry.needsScratchpadsExpansion;
      if (hasScratchpadsRow) entry.needsScratchpadsExpansion = false;
      resetModelPaths(treePaths, [
        ...(applyDefault
          ? treePaths
              .filter((p) => p.endsWith("/") && !p.slice(0, -1).includes("/"))
              .map((p) => p.replace(/\/+$/, ""))
          : []),
        ...(openScratchpads ? [SCRATCHPADS_REL_PATH] : []),
      ]);
    }

    // Complete a deferred focus hand-off, but only if the host still holds
    // focus — never steal it back after the user has moved on.
    if (
      pendingFirstFocusRef.current &&
      model.getVisibleCount() > 0 &&
      document.activeElement === model.getFileTreeContainer()
    ) {
      focusFirstRow();
    }
  }, [treePaths, entry, model, focusFirstRow, resetModelPaths]);

  // Keep tree selection in sync with the active tab.
  useEffect(() => {
    if (!selectedFilePath) return;
    selectOnly(toRel(selectedFilePath));
  }, [selectedFilePath, selectOnly, toRel]);

  // Trees only sorts on insert/reset, but date-modified order shifts as
  // lazily-hydrated stats arrive and as files are saved. Re-sort via
  // resetPaths when any stat changes, preserving expansion and selection.
  // (The name sorts don't depend on stats, so they never need this.)
  const lastStatSignatureRef = useRef<string | null>(null);
  useEffect(() => {
    if (sortOrder !== "date-modified") return;
    const map = entry.sortState.modifiedByRelPath;
    const signature = treePaths
      .map((p) => {
        const canonical = p.replace(/\/+$/, "");
        return `${canonical}:${map.get(canonical) ?? 0}`;
      })
      .sort()
      .join("\n");
    if (signature === lastStatSignatureRef.current) return;

    // Never yank an in-progress inline edit (rename/create): retry on the
    // next data tick instead by leaving the signature unrecorded.
    const container = model.getFileTreeContainer();
    if (container?.shadowRoot?.querySelector("[data-item-rename-input]")) {
      return;
    }
    lastStatSignatureRef.current = signature;

    resetModelPaths(treePaths);
  }, [treePaths, fileMetadataList, sortOrder, entry, model, resetModelPaths]);

  // Map the externally-owned FileTreeMode onto trees' built-in editing flows,
  // then release the mode immediately: trees owns the edit session itself.
  // fallow-ignore-next-line complexity
  useEffect(() => {
    if (mode.type === "renaming") {
      model.startRenaming(toRel(mode.path));
      onModeChange(FILE_TREE_IDLE);
    } else if (mode.type === "creating") {
      const parentRel =
        mode.parentPath === basePath ? "" : toRel(mode.parentPath);
      let name = mode.itemType === "file" ? "untitled.md" : "untitled";
      let candidate = parentRel ? `${parentRel}/${name}` : name;
      let counter = 2;
      while (model.getItem(candidate)) {
        name =
          mode.itemType === "file"
            ? `untitled-${counter}.md`
            : `untitled-${counter}`;
        candidate = parentRel ? `${parentRel}/${name}` : name;
        counter += 1;
      }
      if (parentRel) {
        const parent = model.getItem(parentRel);
        if (parent && "expand" in parent) parent.expand();
      }
      model.add(mode.itemType === "directory" ? `${candidate}/` : candidate);
      entry.pendingCreate = { path: candidate, itemType: mode.itemType };
      model.scrollToPath(candidate);
      model.startRenaming(candidate, { removeIfCanceled: true });
      onModeChange(FILE_TREE_IDLE);
    }
  }, [mode, entry, model, basePath, toRel, onModeChange]);

  // The row a right-click landed on, whose menu is open. The tree is one
  // trigger (its rows live in a shadow root trees owns), so the row comes
  // from the event, as clicks' do.
  const [menuRow, setMenuRow] = useState<MenuRow | null>(null);
  const renamingFromMenuRef = useRef(false);
  const handleTreeContextMenu = useCallback(
    (event: React.MouseEvent) => {
      const row = findRowInComposedPath(event.nativeEvent);
      // Off the rows (or mid-scroll, which trees claims): no menu at all.
      if (!row || event.defaultPrevented) {
        event.preventDefault();
        return;
      }
      model.getItem(row.path)?.focus();
      renamingFromMenuRef.current = false;
      setMenuRow({
        path: row.path,
        kind: row.type === "folder" ? "directory" : "file",
      });
    },
    [findRowInComposedPath, model],
  );

  const renderRowMenu = (item: MenuRow) => {
    const abs = toAbs(item.path);
    // App-owned paths (.notefig and its scratchpads folder) can't be
    // renamed or deleted; creating files inside them stays allowed.
    const isProtected = isProtectedTreePath(item.path.replace(/\/+$/, ""));
    return (
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          // Back to the row, as the tree's keyboard expects; not when the
          // menu started a rename, whose input has the focus.
          event.preventDefault();
          if (!renamingFromMenuRef.current) model.getItem(item.path)?.focus();
        }}
      >
        {item.kind === "file" && (
          <ContextMenuItem
            onSelect={() => openFileAtPath(item.path, { intent: "new-tab" })}
          >
            <OpenInNewTabIcon />
            {t("openInNewTab")}
          </ContextMenuItem>
        )}
        {ui.revealInFolder && (
          <ContextMenuItem onSelect={() => reveal(ui, abs)}>
            <FolderOpen />
            {t(revealLabel())}
          </ContextMenuItem>
        )}
        {item.kind === "directory" && (
          <>
            <ContextMenuItem
              onSelect={() =>
                onModeChange({
                  type: "creating",
                  parentPath: abs,
                  itemType: "file",
                })
              }
            >
              <FilePlus />
              {t("newFile", "New File")}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                onModeChange({
                  type: "creating",
                  parentPath: abs,
                  itemType: "directory",
                })
              }
            >
              <FolderPlus />
              {t("newFolder", "New Folder")}
            </ContextMenuItem>
          </>
        )}
        {!isProtected && (
          <>
            <ContextMenuItem
              disabled={containsOpenTab(abs)}
              onSelect={() => {
                renamingFromMenuRef.current = true;
                model.startRenaming(item.path);
              }}
            >
              <IconPencil />
              {t("rename", "Rename")}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => setPendingDelete({ path: abs, type: item.kind })}
            >
              <IconBin />
              {t("delete", "Delete")}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    );
  };

  // The keyboard's way to a row's menu (Shift+F10, the menu key): the
  // same right-click, at the focused row, so it opens there.
  const openFocusedRowMenu = useCallback(
    (event: React.KeyboardEvent) => {
      const focused = model.getFocusedItem();
      const rowEl = focused
        ? model
            .getFileTreeContainer()
            ?.shadowRoot?.querySelector<HTMLElement>(
              `[data-item-path="${CSS.escape(focused.getPath())}"]`,
            )
        : null;
      if (!rowEl) return;
      event.preventDefault();
      const rect = rowEl.getBoundingClientRect();
      rowEl.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: rect.left + 16,
          clientY: rect.bottom,
        }),
      );
    },
    [model],
  );

  const handleHostKeyDown = useCallback<
    NonNullable<TreesFileTreeProps["onKeyDown"]>
  >(
    // fallow-ignore-next-line complexity
    (event) => {
      if (
        event.key === "ContextMenu" ||
        (event.shiftKey && event.key === "F10")
      ) {
        openFocusedRowMenu(event);
        return;
      }
      if (event.key === "Enter") {
        const inEditable = event.nativeEvent
          .composedPath()
          .some((t) => t instanceof HTMLInputElement);
        if (!inEditable) {
          const focused = model.getFocusedItem();
          if (focused && !focused.isDirectory()) {
            openFileAtPath(focused.getPath());
          }
        }
        return;
      }
      if (
        onDelete &&
        event.key === "Backspace" &&
        (event.metaKey || event.ctrlKey)
      ) {
        const focused = model.getFocusedItem();
        if (
          focused &&
          !isProtectedTreePath(focused.getPath().replace(/\/+$/, ""))
        ) {
          event.preventDefault();
          setPendingDelete({
            path: toAbs(focused.getPath()),
            type: focused.isDirectory() ? "directory" : "file",
          });
        }
      }
    },
    [onDelete, model, toAbs, openFileAtPath],
  );

  // Protocol drops (dnd-kit pointer drags, e.g. dragging an image out of the
  // editor) can't target shadow-DOM rows, so the whole tree is one dropzone
  // and the destination folder comes from hit-testing the drop point.
  const treeDrop = dropZoneProps({
    accepts: ["image-asset"],
    dropEffect: "move",
    onDrop: (payload, info) => {
      let destDir = basePath;
      const container = model.getFileTreeContainer();
      const hit = container?.shadowRoot?.elementFromPoint(
        info.position.x,
        info.position.y,
      );
      const rowEl = hit?.closest<HTMLElement>("[data-item-path]");
      const rel = rowEl?.dataset.itemPath;
      if (rel) {
        destDir =
          rowEl?.dataset.itemType === "folder"
            ? toAbs(rel)
            : getDirectoryPath(toAbs(rel));
      }
      moveIntoFolder(
        {
          filesOf: (root) => core.workspace(root).files,
          fs: core.use("platform").fs,
          editors: core.editors,
        },
        payload,
        destDir,
      );
    },
  });

  return (
    <ContextMenu onOpenChange={(open) => !open && setMenuRow(null)}>
      <ContextMenuTrigger asChild onContextMenu={handleTreeContextMenu}>
        <div
          className={cn(
            "min-h-0 grow transition-colors",
            "data-[mtr-drop-over=true]:shadow-[0_0_0_1px_hsl(var(--ring))_inset]",
            "data-[mtr-drop-over=true]:bg-[hsl(var(--ring)/0.06)]",
          )}
          data-mtr-dropzone={treeDrop["data-mtr-dropzone"]}
          ref={treeDrop.ref}
        >
          <TreesFileTree
            model={model}
            onClick={handleHostClick}
            onClickCapture={handleHostClickCapture}
            onKeyDown={handleHostKeyDown}
            onMouseOver={handleHostMouseOver}
            onDragStart={handleHostDragStart}
            onFocus={handleHostFocus}
            tabIndex={-1}
            data-focus-key="sidebar-first-file-item"
            style={{ height: "100%" }}
          />

          {pendingDelete && (
            <AlertDialog
              open
              onOpenChange={(open) => {
                if (!open) setPendingDelete(null);
              }}
            >
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {t("deleteConfirmTitle", 'Delete "{{name}}"?', {
                      name: getFileName(pendingDelete.path),
                    })}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {pendingDelete.type === "directory"
                      ? t(
                          "deleteDirectoryConfirm",
                          "This will permanently delete the folder and all its contents. This action cannot be undone.",
                        )
                      : t(
                          "deleteFileConfirm",
                          "This will permanently delete the file. This action cannot be undone.",
                        )}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel onClick={() => setPendingDelete(null)}>
                    {t("cancel", "Cancel")}
                  </AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => {
                      if (pendingDelete && onDelete) {
                        onDelete(pendingDelete.path);
                      }
                      setPendingDelete(null);
                    }}
                  >
                    {t("delete", "Delete")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </ContextMenuTrigger>
      {menuRow && renderRowMenu(menuRow)}
    </ContextMenu>
  );
}
