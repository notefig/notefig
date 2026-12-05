import { useState, useEffect } from "react";

const COLLAPSE_TWEEN_MS = 200;

/**
 * The open/close tween's two flags: `rendered` keeps the column mounted
 * until the close tween has played; `expanded` flips once the open has
 * painted at 0, so the width has a 0 to tween from. Presentation only —
 * nothing reads the timer for state.
 */
export function useSidebarCollapseTween(isCollapsed: boolean) {
  const [rendered, setRendered] = useState(!isCollapsed);
  const [expanded, setExpanded] = useState(!isCollapsed);

  useEffect(() => {
    if (!isCollapsed) {
      setRendered(true);
      // Two frames: the first paints the column at 0, the second widens
      // it. One frame isn't enough when mounting the column is slow — the
      // mount and the widening then land in one paint, and a width that
      // was never drawn at 0 has nothing to tween from.
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setExpanded(true));
      });
      return () => cancelAnimationFrame(frame);
    }
    setExpanded(false);
    const timer = setTimeout(() => setRendered(false), COLLAPSE_TWEEN_MS);
    return () => clearTimeout(timer);
  }, [isCollapsed]);

  return { rendered, expanded };
}

export type SidebarCollapseTween = ReturnType<typeof useSidebarCollapseTween>;
