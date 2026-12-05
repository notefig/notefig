/**
 * The Everything view's pieces shared by its lists: section titles, how a
 * row arrives, and what shows when there is nothing at all (All caught up).
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@notefig/ui/utils";

/**
 * How a row arrives: it fades in, settling down from just above, so what
 * changed is seen to change — a turn that starts, one that stops to ask,
 * one that finishes. Rows already shown keep still (they keep their keys);
 * rows that leave go at once, since what replaces them is what to read.
 */
export const ARRIVE_CLASS =
  "animate-in fade-in-0 slide-in-from-top-1 duration-200 ease-out motion-reduce:animate-none";

/** How a section or the empty state appears: a fade, without movement. */
const APPEAR_CLASS =
  "animate-in fade-in-0 duration-300 motion-reduce:animate-none";

export function SectionTitle({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <h3
      className={cn(
        "flex items-center gap-1.5 px-2 pb-1 text-[0.65625rem] font-medium text-muted-foreground",
        className,
      )}
    >
      <span className="truncate">{children}</span>
    </h3>
  );
}

/** Nothing is running and nothing needs the user: say so, calmly, rather
 *  than leave a gap — the list is finished, and that should feel like it. */
export function AllCaughtUp() {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "mx-1 mt-1 flex shrink-0 flex-col items-center gap-2 rounded-[10px] border border-dashed border-border/80 px-3 pb-5 pt-6 text-center",
        APPEAR_CLASS,
      )}
    >
      <svg
        aria-hidden="true"
        width="56"
        height="34"
        viewBox="0 0 56 34"
        className="text-success"
      >
        <path
          d="M3 30 C 14 30, 16 10, 28 16 S 44 6, 53 4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <circle cx="53" cy="4" r="3" fill="currentColor" />
      </svg>
      <span className="text-[0.78125rem] font-medium">
        {t("attentionAllCaughtUp")}
      </span>
      <span className="max-w-[16rem] text-[0.65625rem] leading-normal text-muted-foreground">
        {t("attentionAllCaughtUpHint")}
      </span>
    </div>
  );
}
