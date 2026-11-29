/**
 * Pure helpers for link handling in the Tiptap editor: classifying hrefs,
 * resolving workspace-internal targets, and normalizing user input from the
 * link modal.
 */

import { getDirectoryPath, isTextFile } from "@/utils/fs";
import { path as pathutil, relativeTreePath } from "@/utils/path";

/** URLs we open outside the app (OS browser / mail client). */
export function isExternalUrl(url: string): boolean {
  return /^(https?|mailto):/i.test(url);
}

/** Join a native base dir with a markdown ("/"-separated) href and resolve
 *  "." / ".." segments, clamped at the filesystem root. Returns native. */
export function resolvePath(baseDir: string, relative: string): string {
  const posixBase = pathutil.toPosixAbsolute(baseDir);
  const parts = `${posixBase}/${relative}`.split("/");
  // Root segments ".." can never pop: posix [""], drive ["C:"], UNC 4.
  const rootCount = posixBase.startsWith("//") ? 4 : 1;
  const kept = parts.slice(0, rootCount);
  const resolved: string[] = [];
  for (const segment of parts.slice(rootCount)) {
    if (!segment || segment === ".") continue;
    if (segment === "..") resolved.pop();
    else resolved.push(segment);
  }
  return pathutil.normalize([...kept, ...resolved].join("/") || "/");
}

/**
 * Absolute workspace paths an internal href may refer to, in priority order:
 * relative to the containing file (markdown convention) first, workspace
 * root as fallback — mirroring how image paths resolve. Every candidate is
 * clamped to the workspace so a hostile href ("../../../etc/passwd") never
 * resolves outside it.
 */
export function buildInternalCandidates(
  href: string,
  { fileDir, basePath }: { fileDir: string; basePath: string },
): string[] {
  const candidates =
    href.startsWith("/") || pathutil.isAbsolute(href)
      ? [href]
      : [...new Set([resolvePath(fileDir, href), resolvePath(basePath, href)])];

  return candidates.filter((candidate) => {
    const rel = pathutil.relative(basePath, candidate);
    return rel !== undefined && rel !== "";
  });
}

/**
 * The href a page link (MET-78's "@" suggestion) writes into the document,
 * tree-domain ("/"-separated) like every markdown path: relative to the
 * containing file when the target sits under its directory (the markdown
 * convention, and buildInternalCandidates' first candidate), else
 * workspace-root-relative (the image-drop precedent, covered by the
 * resolver's fallback). Kept in this file so the writer of the convention
 * sits beside its reader. `pathutil.relative` is containment-only, so
 * upward targets never produce ".." chains.
 */
export function pageLinkHref(
  filePath: string,
  basePath: string,
  relativePath: string,
): string {
  const target = pathutil.join(basePath, pathutil.fromTreePath(relativePath));
  return encodeHrefPath(
    relativeTreePath(getDirectoryPath(filePath), target) || relativePath,
  );
}

/**
 * A path as an href writes it: "#" would start a heading anchor and "%" an
 * escape, so both are percent-encoded ("notes#1.md" → "notes%231.md").
 * Everything else stays readable in the markdown.
 */
export function encodeHrefPath(path: string): string {
  return path.replace(/%/g, "%25").replace(/#/g, "%23");
}

/**
 * The path an href's file part names: percent-decoded, so the links above
 * and hand-written ones ("My%20Notes.md") both resolve. A malformed escape
 * is kept as typed ("100%.md").
 */
export function decodeHrefPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * Normalize link-modal input. Bare domains ("google.com") get https://
 * prepended; anything that already names a scheme, an in-workspace path
 * (/abs, ./rel, ../rel, #anchor), or a file the editor can open
 * ("notes.md") is kept as-is.
 */
export function normalizeLinkInput(value: string): string {
  const keepAsIs =
    /^(https?|mailto|data|asset):/i.test(value) ||
    value.startsWith("/") ||
    value.startsWith("./") ||
    value.startsWith("../") ||
    value.startsWith("#") ||
    isTextFile(value);

  return keepAsIs ? value : `https://${value}`;
}
