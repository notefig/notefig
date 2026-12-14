/**
 * What a file or folder offers, the same from every right-click menu that
 * shows one (the file tree, the sidebar's places) and from the command
 * palette while its tab is in front: open it in a new tab, show it in the
 * system's file manager (MET-291), copy its path or its markdown, and,
 * where its workspace's tree is at hand, create inside it, rename it or
 * delete it.
 */
import { createContext } from "react";
import {
  FilePlus,
  FileText,
  FolderPlus,
  FolderSearch,
  Link,
  PencilLine,
  Trash2,
} from "lucide-react";
import { OpenInNewTabIcon } from "@notefig/ui/open-intent";
import { copyTextToClipboard } from "@notefig/ui/clipboard";
import type { Core } from "@notefig/core";
import { useCore } from "@notefig/core/react";
import { ContextMenuContent } from "@notefig/ui/context-menu";
import type { MenuAction, MenuActions } from "@/modules/action-contexts";
import { MenuActionItems } from "@/components/menu-actions";
import type { FileTreeMode } from "@/components/editor/file-tree";
import { isProtectedTreePath } from "@/modules/scratchpads";
import i18n from "@/utils/intl";
import { relativeTreePath } from "@/utils/path";

/** What this system calls its file manager, as a `utils/intl.ts` key. */
const revealLabel = () =>
  navigator.platform.startsWith("Mac")
    ? "revealInFinder"
    : navigator.platform.startsWith("Win")
      ? "showInExplorer"
      : "showInFolder";

/** The tree of a workspace, which renames, deletes and creates in place. */
export interface FileTree {
  root: string;
  edit: (mode: FileTreeMode) => void;
}

/** The sidebar's tree, handed by the shell to the file tabs that offer its
 *  edits in the palette. A context, so it reaches the kept-mounted editors
 *  without rebuilding their tab elements. */
export const FileTreeContext = createContext<FileTree | undefined>(undefined);

export interface FileActionOptions {
  kind?: "file" | "directory";
  onOpenInNewTab?: () => void;
  /** Its edits are offered for paths inside `tree.root`. */
  tree?: FileTree;
  /** Renaming would orphan open tabs (a folder that holds one). */
  renameBlocked?: boolean;
}

export function fileActions(
  { editors, platform }: Pick<Core, "editors" | "platform">,
  path: string,
  { kind = "file", onOpenInNewTab, tree, renameBlocked }: FileActionOptions,
): MenuActions {
  const { t } = i18n;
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
            icon: FolderSearch,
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
      icon: Link,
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
  // Each hands the focus to the tree's name field or its delete dialog.
  const edit = (
    id: string,
    label: string,
    icon: MenuAction["icon"],
    mode: FileTreeMode,
  ): MenuAction => ({
    id,
    label,
    icon,
    movesFocus: true,
    onSelect: () => tree.edit(mode),
  });
  const creates =
    kind === "directory"
      ? [
          edit("new-file", t("newFile"), FilePlus, {
            type: "creating",
            parentPath: path,
            itemType: "file",
          }),
          edit("new-folder", t("newFolder"), FolderPlus, {
            type: "creating",
            parentPath: path,
            itemType: "directory",
          }),
        ]
      : [];
  // App-owned paths (.notefig and its scratchpads folder) can't be renamed
  // or deleted; creating files inside them stays allowed.
  if (isProtectedTreePath(relative)) return [show, creates];
  const rename = {
    ...edit("rename", t("rename"), PencilLine, { type: "renaming", path }),
    disabled: renameBlocked,
  };
  const remove = {
    ...edit("delete", t("delete"), Trash2, {
      type: "deleting",
      path,
      itemType: kind,
    }),
    destructive: true,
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
  return <MenuActionItems actions={fileActions(useCore(), path, options)} />;
}
