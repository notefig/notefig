/**
 * Following a link from the editor: an external URL opens in the OS, a
 * workspace file opens in a new tab, and a `#fragment` moves to the heading
 * it names (MET-264), in the same document for a bare "#heading" or in the
 * opened file for "notes.md#heading". Followed by Mod+click in the editor
 * or the link bubble menu's Open button.
 */

import { toast } from "sonner";
import i18n from "@/utils/intl";
import type { Core } from "@notefig/core";
import type {
  FileSystemSurface,
  PlatformUiSurface,
} from "@/adapters/platform-adapter.interface";
import type { EditorsApi } from "@/modules/editors";
import { getDirectoryPath } from "@/utils/fs";
import {
  isExternalUrl,
  buildInternalCandidates,
  decodeHrefPath,
} from "./tiptap-link-utils";
import { splitHref } from "./heading-anchors";

/** What a link points at: outside the app, a heading of this document,
 *  or a workspace file (optionally at one of its headings). */
export type LinkKind = "external" | "heading" | "file";

export function linkKind(href: string): LinkKind {
  if (isExternalUrl(href)) return "external";
  const { path, fragment } = splitHref(href);
  return !path && fragment ? "heading" : "file";
}

/** What following a link drives. */
export interface LinkFollower {
  fs: Pick<FileSystemSurface, "exists">;
  ui: Pick<PlatformUiSurface, "openExternal">;
  tabs: Pick<Core["tabs"], "open">;
  editors: Pick<EditorsApi, "goTo">;
}

/** How following went; anything but "followed" is the user's to hear. */
export type FollowOutcome =
  | "followed"
  | "file-not-found"
  | "cannot-open"
  | "heading-not-found";

export async function followLink(
  core: LinkFollower,
  href: string,
  { filePath, basePath }: { filePath: string; basePath: string },
): Promise<FollowOutcome> {
  const kind = linkKind(href);
  if (kind === "external") {
    void core.ui.openExternal(href);
    return "followed";
  }
  const { path, fragment } = splitHref(href);
  const goToHeading = async (documentPath: string) =>
    (await core.editors.goTo(documentPath, { heading: fragment }))
      ? "followed"
      : "heading-not-found";
  if (kind === "heading") return goToHeading(filePath);

  const target = await existingFile(core.fs, path, {
    fileDir: getDirectoryPath(filePath),
    basePath,
  });
  if (!target) return "file-not-found";
  if (!core.tabs.open(target, { intent: "new-tab" })) return "cannot-open";
  return fragment ? goToHeading(target) : "followed";
}

/** The first candidate the href may name that exists as a file. */
async function existingFile(
  fs: LinkFollower["fs"],
  path: string,
  dirs: { fileDir: string; basePath: string },
): Promise<string | undefined> {
  const candidates = buildInternalCandidates(decodeHrefPath(path), dirs);
  const results = await fs.exists(candidates);
  return candidates.find((candidate) =>
    results.some(
      (r) => r.path === candidate && r.exists && r.type !== "directory",
    ),
  );
}

/** The message a failed follow shows, by outcome. */
const FAILURE_MESSAGE = {
  "file-not-found": "linkFileNotFound",
  "cannot-open": "linkCannotOpenInEditor",
  "heading-not-found": "linkHeadingNotFound",
} as const;

/** Follow a link, telling the user when it led nowhere. */
export async function followLinkAndReport(
  core: LinkFollower,
  href: string,
  where: { filePath: string; basePath: string },
): Promise<void> {
  if (!href) return;
  const outcome = await followLink(core, href, where);
  if (outcome !== "followed") {
    toast.error(i18n.t(FAILURE_MESSAGE[outcome], { href }));
  }
}

/**
 * Mark the editor root while Mod is held (`data-mod-held`), so its links
 * show a pointer: the cue that a click follows them. Read from the event,
 * so it is right on the next mouse move or key press either way.
 */
export function markModHeld(
  dom: Element,
  event: MouseEvent | KeyboardEvent,
): void {
  dom.toggleAttribute("data-mod-held", event.metaKey || event.ctrlKey);
}

/** The href of the link a primary Mod+click landed on, if any. */
export function modClickedHref(event: MouseEvent): string | null {
  if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return null;
  const target = event.target;
  const link =
    target instanceof Element ? target.closest("a[href]") : null;
  return link?.getAttribute("href") ?? null;
}
