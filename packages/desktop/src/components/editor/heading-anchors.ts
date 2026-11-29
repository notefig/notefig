/**
 * Heading anchors: the `#fragment` a markdown link uses to point at a
 * heading (MET-264). Slugs follow GitHub's rules (github-slugger), since
 * that is what READMEs and their tables of contents are written against:
 * lowercase, drop everything but letters, marks, numbers, connector
 * punctuation, spaces and hyphens, then turn each space into a hyphen.
 * Repeated slugs get `-1`, `-2`… in document order.
 */

import type { Node as PMNode } from "@tiptap/pm/model";
import { extractOutline } from "./document-outline";

const NOT_SLUG_CHAR = /[^\p{L}\p{M}\p{N}\p{Pc} -]/gu;

/** GitHub's slug for one heading's text, before de-duplication. */
export function headingSlug(text: string): string {
  return text.toLowerCase().replace(NOT_SLUG_CHAR, "").replace(/ /g, "-");
}

/** Assigns slugs in document order, suffixing repeats as GitHub does. */
function createSlugger(): (text: string) => string {
  const occurrences = new Map<string, number>();
  return (text) => {
    const base = headingSlug(text);
    let slug = base;
    while (occurrences.has(slug)) {
      const count = occurrences.get(base)! + 1;
      occurrences.set(base, count);
      slug = `${base}-${count}`;
    }
    occurrences.set(slug, 0);
    return slug;
  };
}

/** A fragment as written in an href, compared the way a browser would:
 *  percent-decoded (a malformed escape is kept verbatim) and lowercased. */
function normalizeFragment(fragment: string): string {
  let decoded = fragment;
  try {
    decoded = decodeURIComponent(fragment);
  } catch {
    // Keep the raw text: "#100%" is a valid thing to have typed.
  }
  return decoded.toLowerCase();
}

/**
 * The document position of the heading `fragment` names (without its
 * leading "#"), or null when no heading carries that anchor.
 */
export function findHeadingAnchor(doc: PMNode, fragment: string): number | null {
  const wanted = normalizeFragment(fragment);
  if (!wanted) return null;
  // `find` stops at the match, so the slugger has seen exactly the
  // headings before it: the repeat suffixes line up with GitHub's.
  const slugOf = createSlugger();
  return extractOutline(doc).find((h) => slugOf(h.text) === wanted)?.pos ?? null;
}

/** An internal href split at its first "#": the file part (empty for a
 *  link within the same document) and the fragment (empty when none). */
export function splitHref(href: string): { path: string; fragment: string } {
  const hash = href.indexOf("#");
  if (hash === -1) return { path: href, fragment: "" };
  return { path: href.slice(0, hash), fragment: href.slice(hash + 1) };
}
