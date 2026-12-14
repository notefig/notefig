import { useCore } from "@notefig/core/react";
import { useCallback } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { getFileName } from "@/utils/fs";
import { runTabHistoryAction } from "@/modules/tabs/tab-controllers";
import { tabKind } from "@/modules/tabs/tab-id";
import type { FileTreeMode } from "@/components/editor/file-tree";

export interface WorkspaceCommandsOptions {
  workspacePath: string;
  activeTabId: string | null;
  getFocusedTabId: () => string | null;
  getSelectedText: () => string | undefined;
  /** Show the file tree, expanding the sidebar if collapsed (file creation
   *  lands in the tree's inline name input). */
  showFileTree: () => void;
  setFileTreeMode: (mode: FileTreeMode) => void;
  openSearchPanel: (options?: {
    filePattern?: string;
    initialQuery?: string;
  }) => void;
  openSessionsSidebar: () => void;
}

export interface WorkspaceCommands {
  handleNewScratchpad: () => void;
  /** Rename, delete or create in the file tree, showing it first. */
  editFileTree: (mode: FileTreeMode) => void;
  handleNewFile: () => void;
  handleNewDirectory: () => void;
  /** Undo/redo inside the focused tab, if its type keeps a history. */
  runHistoryAction: (action: "undo" | "redo") => void;
  handleToggleFullscreen: () => void;
  handleSearchInFile: () => void;
  handleSearchInFiles: () => void;
}

/**
 * The workspace's command handlers (fed to CommandPalette) and their
 * keyboard shortcuts: Mod+N new scratchpad, Mod+F search in file,
 * Mod+Shift+F global search, Mod+Shift+A agent sessions sidebar.
 */
/**
 * What a selection seeds the search box with: the text without the
 * whitespace a drag picks up at either end (a selection that starts on the
 * space before a token, or runs onto the next line). Nothing, when only
 * whitespace was selected.
 */
function seedQuery(selectedText: string | undefined): string | undefined {
  const trimmed = selectedText?.trim();
  return trimmed ? trimmed : undefined;
}

export function useWorkspaceCommands({
  workspacePath,
  activeTabId,
  getFocusedTabId,
  getSelectedText,
  showFileTree,
  setFileTreeMode,
  openSearchPanel,
  openSessionsSidebar,
}: WorkspaceCommandsOptions): WorkspaceCommands {
  const core = useCore();
  // "New Scratchpad" is instant and nameless; "New File" keeps the
  // explicit inline-naming flow in the tree.
  const handleNewScratchpad = useCallback(() => {
    core.workspace(workspacePath).scratchpads.createAndOpen();
  }, [core, workspacePath]);

  // File tree edits land in the tree's inline name input or its delete
  // confirmation, so the tree comes into view first.
  const editFileTree = useCallback(
    (mode: FileTreeMode) => {
      showFileTree();
      setFileTreeMode(mode);
    },
    [showFileTree, setFileTreeMode],
  );

  const handleNewFile = useCallback(
    () =>
      editFileTree({
        type: "creating",
        parentPath: workspacePath,
        itemType: "file",
      }),
    [workspacePath, editFileTree],
  );

  const handleNewDirectory = useCallback(
    () =>
      editFileTree({
        type: "creating",
        parentPath: workspacePath,
        itemType: "directory",
      }),
    [workspacePath, editFileTree],
  );

  const runHistoryAction = useCallback(
    (action: "undo" | "redo") => {
      const focusedTabId = getFocusedTabId();
      if (!focusedTabId) return;
      runTabHistoryAction(focusedTabId, action);
    },
    [getFocusedTabId],
  );

  const handleToggleFullscreen = useCallback(() => {
    void core
      .use("platform")
      .ui.toggleFullscreen()
      .catch((error: unknown) => {
        console.error("Failed to toggle fullscreen:", error);
      });
  }, [core]);

  /**
   * Mod+F — search within the active tab. The file filter only means
   * something for a file tab; on any other kind (an agent session, the
   * release notes) this falls back to an unfiltered search, seeded with
   * whatever is selected in that tab.
   */
  const handleSearchInFile = useCallback(() => {
    const selectedText = seedQuery(getSelectedText());
    const searchableFile =
      activeTabId && tabKind(activeTabId) === "file" ? activeTabId : null;

    openSearchPanel({
      filePattern: searchableFile ? getFileName(searchableFile) : undefined,
      initialQuery: selectedText,
    });
  }, [activeTabId, getSelectedText, openSearchPanel]);

  /** Mod+Shift+F — global search across all files */
  const handleSearchInFiles = useCallback(() => {
    const selectedText = seedQuery(getSelectedText());

    openSearchPanel({ initialQuery: selectedText });
  }, [getSelectedText, openSearchPanel]);

  useHotkey("Mod+N", () => {
    handleNewScratchpad();
  });

  useHotkey("Mod+F", () => {
    handleSearchInFile();
  });

  useHotkey("Mod+Shift+F", () => {
    handleSearchInFiles();
  });

  useHotkey("Mod+Shift+A", () => {
    openSessionsSidebar();
  });

  return {
    handleNewScratchpad,
    editFileTree,
    handleNewFile,
    handleNewDirectory,
    runHistoryAction,
    handleToggleFullscreen,
    handleSearchInFile,
    handleSearchInFiles,
  };
}
