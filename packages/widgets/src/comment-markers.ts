/**
 * The walk both comment-kept widgets parse with (the prompt widget's marker,
 * an agent widget's): each comment in a parsed markdown DOM handed to
 * `replace`, which answers what it becomes — an element `parseHTML`
 * matches, "drop" to take it out, or null to leave it.
 *
 * This hook is the last moment the comments exist: markdown-it emits them
 * verbatim (html: true) and DOMParser keeps them, but ProseMirror's own
 * DOMParser handles only element and text nodes, so anything still a
 * comment by then is dropped without a trace.
 *
 * A manual childNodes recursion rather than querySelectorAll (which cannot
 * select comments) or a TreeWalker (which the conversion worker's linkedom
 * shim does not expose) — plain childNodes works in both DOMs.
 */
export function replaceComments(
  element: HTMLElement,
  replace: (data: string, doc: Document) => HTMLElement | "drop" | null,
): void {
  const COMMENT_NODE = 8;
  const ELEMENT_NODE = 1;
  const doc = element.ownerDocument;
  if (!doc) return;
  const walk = (parent: Node): void => {
    // Snapshot: replaceChild mutates the live childNodes list.
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === ELEMENT_NODE) {
        walk(child);
        continue;
      }
      if (child.nodeType !== COMMENT_NODE) continue;
      const next = replace((child as unknown as { data: string }).data ?? "", doc);
      if (next === "drop") parent.removeChild(child);
      else if (next) parent.replaceChild(next, child);
    }
  };
  walk(element);
}
