/** The nearest scrollable ancestor: the document's scroller, for anything in
 *  the editor. */
export function findScroller(from: HTMLElement): HTMLElement {
  let el: HTMLElement | null = from.parentElement;
  while (el) {
    const overflowY = getComputedStyle(el).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return el;
    el = el.parentElement;
  }
  return from.parentElement ?? from;
}
