import { useState, useEffect } from "react";

const COLLAPSE_TWEEN_MS = 200;

/**
 * The open/close tween's two flags: `expanded` is the column's width
 * (open or 0), which tweens itself; `rendered` keeps what's inside the
 * column showing until the close tween has played. The column itself
 * never leaves the page, so an open has its 0 to tween from in the
 * frame it's asked for. Presentation only — nothing reads the timer for
 * state.
 */
export function useSidebarCollapseTween(isCollapsed: boolean) {
  const [hidden, setHidden] = useState(isCollapsed);

  useEffect(() => {
    if (!isCollapsed) return;
    const timer = setTimeout(() => setHidden(true), COLLAPSE_TWEEN_MS);
    return () => {
      clearTimeout(timer);
      setHidden(false);
    };
  }, [isCollapsed]);

  return { rendered: !isCollapsed || !hidden, expanded: !isCollapsed };
}

export type SidebarCollapseTween = ReturnType<typeof useSidebarCollapseTween>;
