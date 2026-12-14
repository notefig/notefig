/**
 * What a file or folder offers, the same from every right-click menu that
 * shows one (the file tree, the sidebar's places) and from the command
 * palette while its tab is in front: open it in a new tab, show it in the
 * system's file manager (MET-291), copy its path or its markdown, and,
 * where its workspace's tree is at hand, create inside it, rename it or
 * delete it.
 */
import { Copy, FilePlus, FileText, FolderOpen, FolderPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
// Pierre's set, matching the rows @pierre/trees draws beside the menu.
import { IconBin, IconPencil } from "@pierre/icons";
import { OpenInNewTabIcon } from "@notefig/ui/open-intent";
import { copyTextToClipboard } from "@notefig/ui/clipboard";
import { useCore } from "@notefig/core/react";
import { ContextMenuContent } from "@notefig/ui/context-menu";
import {
  MenuActionItems,
  type MenuAction,
  type MenuActions,
} from "@/components/menu-actions";
import type { FileTreeMode } from "@/components/editor/file-tree";
import { isProtectedTreePath } from "@/modules/scratchpads";
import { relativeTreePath } from "@/utils/path";

/** What this system calls its file manager, as a `utils/intl.ts` key. */
const revealLabel = () =>
  navigator.platform.startsWith("Mac")
    ? "revealInFinder"
    : navigator.platform.startsWith("Win")
      ? "showInExplorer"
      : "showInFolder";

export interface FileActionOptions {
  kind?: "file" | "directory";
  onOpenInNewTab?: () => void;
  /** The tree of a workspace, which renames, deletes and creates in place.
   *  Its edits are offered for paths inside `root`. */
  tree?: { root: string; edit: (mode: FileTreeMode) => void };
  /** Renaming would orphan open tabs (a folder that holds one). */
  renameBlocked?: boolean;
}

export function useFileActions(
  path: string,
  { kind = "file", onOpenInNewTab, tree, renameBlocked }: FileActionOptions,
): MenuActions {
  const { t } = useTranslation();
  const { editors, platform } = useCore();
  const { revealInFolder } = platform.ui;

  const show: MenuAction[] = [
    ...(onOpenInNewTab
      ? [
          {
            id: "open-in-new-tab",
            label: t("openInNewTab"),
            icon: OpenInNewTabIcon,
            onSelect: onOpenInNewTab,
          },
        ]
      : []),
    ...(revealInFolder
      ? [
          {
            id: "reveal",
            label: t(revealLabel()),
            icon: FolderOpen,
            // A menu click has nowhere to throw.
            onSelect: () =>
              void revealInFolder(path).catch((error: unknown) => {
                console.error(`Failed to reveal ${path}:`, error);
              }),
          },
        ]
      : []),
    {
      id: "copy-path",
      label: t("copyPath"),
      icon: Copy,
      onSelect: () => void copyTextToClipboard(path),
    },
    // Only an open document has live markdown to copy.
    ...(editors.instance(path)?.type === "markdown"
      ? [
          {
            id: "copy-markdown",
            label: t("copyMarkdown"),
            icon: FileText,
            onSelect: () =>
              void copyTextToClipboard(editors.get(path).markdownText() ?? ""),
          },
        ]
      : []),
  ];

  const relative = tree && relativeTreePath(tree.root, path);
  if (!tree || relative === undefined) return [show];
  const create = (itemType: "file" | "directory") => () =>
    tree.edit({ type: "creating", parentPath: path, itemType });
  const creates: MenuAction[] =
    kind === "directory"
      ? [
          {
            id: "new-file",
            label: t("newFile"),
            icon: FilePlus,
            onSelect: create("file"),
          },
          {
            id: "new-folder",
            label: t("newFolder"),
            icon: FolderPlus,
            onSelect: create("directory"),
          },
        ]
      : [];
  // App-owned paths (.notefig and its scratchpads folder) can't be renamed
  // or deleted; creating files inside them stays allowed.
  if (isProtectedTreePath(relative)) return [show, creates];
  const rename: MenuAction = {
    id: "rename",
    label: t("rename"),
    icon: IconPencil,
    disabled: renameBlocked,
    onSelect: () => tree.edit({ type: "renaming", path }),
  };
  const remove: MenuAction = {
    id: "delete",
    label: t("delete"),
    icon: IconBin,
    destructive: true,
    onSelect: () => tree.edit({ type: "deleting", path, itemType: kind }),
  };
  return [show, [...creates, rename], [remove]];
}

/** A file's or folder's right-click menu. */
export function FileMenu({
  onCloseAutoFocus,
  ...props
}: FileActionOptions & {
  path: string;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  // The content mounts only while the menu is open, so a list of rows
  // doesn't each work out their actions until one opens.
  return (
    <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
      <FileMenuItems {...props} />
    </ContextMenuContent>
  );
}

function FileMenuItems({
  path,
  ...options
}: FileActionOptions & { path: string }) {
  return <MenuActionItems actions={useFileActions(path, options)} />;
}
