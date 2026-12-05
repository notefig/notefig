import { useLayoutEffect, useRef, type RefObject } from "react";

const MOVE = "translate 280ms cubic-bezier(0.2, 0.8, 0.2, 1)";

/**
 * Rows that change places glide there instead of jumping (FLIP): after
 * each render, every `[data-flip-key]` under `container` is measured; one
 * whose top moved — reordered, or pushed by a row above that grew — starts
 * at its old place (a translate) and eases to the new one. Rows that just
 * appeared have their own entrance. Nothing is kept between renders but
 * the last tops, which only this measures; it runs after every render of
 * the list's owner, a few rows' worth of layout reads.
 */
export function useFlip(container: RefObject<HTMLElement | null>) {
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const rows = [...root.querySelectorAll<HTMLElement>("[data-flip-key]")];
    const base = root.getBoundingClientRect().top - root.scrollTop;
    const topOf = (row: HTMLElement) => row.getBoundingClientRect().top - base;
    // Where each row shows now — a glide still playing included — then
    // where it lies once that glide is let go.
    const shown = rows.map(topOf);
    // "none", not "": a row may carry a transition of its own (a duration
    // class for its entrance applies to every property), which would ease
    // these jumps too.
    for (const row of rows) {
      row.style.transition = "none";
      row.style.translate = "";
    }
    const next = new Map(rows.map((row) => [row.dataset.flipKey!, topOf(row)]));
    const previous = tops.current;
    tops.current = next;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const moved = rows.flatMap((row, index) => {
      const key = row.dataset.flipKey!;
      const before = previous.get(key);
      if (before === undefined) return [];
      const lies = next.get(key)!;
      // Where it showed before this render: its old place, offset by
      // whatever glide was still playing (which is what shows now, less
      // where it lies now).
      const from = before + (shown[index]! - lies);
      const delta = from - lies;
      if (Math.abs(delta) < 1) return [];
      row.style.translate = `0 ${delta}px`;
      return [row];
    });
    if (moved.length === 0) return;
    // Lay the old places out before easing away from them.
    void root.offsetHeight;
    for (const row of moved) {
      row.style.transition = MOVE;
      row.style.translate = "";
    }
  });
}
