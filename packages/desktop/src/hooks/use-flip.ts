import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const MOVE = "translate 280ms cubic-bezier(0.2, 0.8, 0.2, 1)";

/**
 * Rows that change places glide there instead of jumping (FLIP): when
 * `order` (the rows' keys, top to bottom) changes, every `[data-flip-key]`
 * under `container` that moved starts at its old place (a translate) and
 * eases to the new one. Rows that just appeared have their own entrance.
 *
 * Measuring a row is a layout read, and before paint one forces a layout
 * of the whole page — in WebKit, enough to slow every tab switch that
 * re-renders the list. So the glide reads before paint only on a
 * reorder; otherwise where the rows lie is read a frame later, when
 * layout is clean and reading it is free, ready for the next reorder.
 */
export function useFlip(
  container: RefObject<HTMLElement | null>,
  order: readonly string[],
) {
  const tops = useRef(new Map<string, number>());
  const key = order.join("\n");

  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const rows = rowsOf(root);
    // Where each row shows now — a glide still playing included — then
    // where it lies once that glide is let go.
    const shown = rows.map((row) => topOf(root, row));
    // "none", not "": a row may carry a transition of its own (a duration
    // class for its entrance applies to every property), which would ease
    // these jumps too.
    for (const row of rows) {
      row.style.transition = "none";
      row.style.translate = "";
    }
    const previous = tops.current;
    tops.current = measure(root, rows);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const moved = rows.flatMap((row, index) => {
      const before = previous.get(row.dataset.flipKey!);
      if (before === undefined) return [];
      const lies = tops.current.get(row.dataset.flipKey!)!;
      // Where it showed before this render: its old place, offset by
      // whatever glide was still playing (what shows now, less where it
      // lies now).
      const delta = before + (shown[index]! - lies) - lies;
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
    // Only on a reorder: see above.
  }, [container, key]);

  // Every other render (a row grew, a line changed): where the rows lie,
  // read once the frame this render lands in has painted — a task posted
  // from its rAF. (Not in the rAF: after a click or a key, React runs
  // this effect before that frame's layout, and reading there would
  // force it.)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        const root = container.current;
        if (root) tops.current = measure(root, rowsOf(root), glideOf);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  });
}

const rowsOf = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLElement>("[data-flip-key]"),
];

function topOf(root: HTMLElement, row: HTMLElement): number {
  return (
    row.getBoundingClientRect().top -
    root.getBoundingClientRect().top +
    root.scrollTop
  );
}

/** Where each row lies: where it shows, less `offset` (a glide still
 *  playing, when one may be). */
function measure(
  root: HTMLElement,
  rows: HTMLElement[],
  offset: (row: HTMLElement) => number = () => 0,
) {
  return new Map(
    rows.map((row) => [row.dataset.flipKey!, topOf(root, row) - offset(row)]),
  );
}

/** How far a glide playing has a row from where it lies. */
function glideOf(row: HTMLElement): number {
  const translate = getComputedStyle(row).translate;
  return translate === "none" ? 0 : parseFloat(translate.split(" ")[1] ?? "0");
}
