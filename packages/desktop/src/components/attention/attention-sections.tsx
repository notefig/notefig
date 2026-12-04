/**
 * The Everything view's attention sections: their titles, the asks as
 * cards (Needs you), the finished or failed turns as rows (New), and what
 * shows when there is neither, nor anything running (All caught up).
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@notefig/ui/utils";
import type { AttentionItem } from "@/utils/attention";
import { AttentionCard, AttentionRow } from "./attention-item";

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
  count,
  urgent = false,
  className,
  children,
}: {
  /** How many rows the section holds, when that is news in itself. */
  count?: number;
  /** The count in the warning colour: the rows are waiting on the user. */
  urgent?: boolean;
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
      {count !== undefined && (
        <span
          className={cn(
            "shrink-0 font-normal tabular-nums",
            urgent ? "text-warning" : "text-muted-foreground/70",
          )}
        >
          {count}
        </span>
      )}
    </h3>
  );
}

/** Asks the agent is blocked on, as cards answered (or opened) in place. */
export function NeedsYouSection({ items }: { items: AttentionItem[] }) {
  const { t } = useTranslation();
  return (
    <section
      className={cn("flex shrink-0 flex-col gap-2 px-0.5 pt-5", APPEAR_CLASS)}
    >
      <SectionTitle count={items.length} urgent className="-mx-1 pb-0">
        {t("attentionNeedsYou")}
      </SectionTitle>
      {items.map((item) => (
        <AttentionCard
          key={`${item.target.kind}:${item.taskId}:${item.turnId}`}
          item={item}
        />
      ))}
    </section>
  );
}

/** Turns that finished or failed since the user last looked. */
export function NewSection({ items }: { items: AttentionItem[] }) {
  const { t } = useTranslation();
  return (
    <section className={cn("flex shrink-0 flex-col pt-5", APPEAR_CLASS)}>
      <SectionTitle count={items.length}>{t("attentionNew")}</SectionTitle>
      {items.map((item) => (
        <AttentionRow
          key={`${item.target.kind}:${item.taskId}:${item.turnId}`}
          item={item}
        />
      ))}
    </section>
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

/**
 * What needs the user, by kind: the asks (Needs you), then the turns that
 * finished or failed (New) — or, when there is none and nothing is
 * running (`idle`), that the list is finished.
 */
export function AttentionSections({
  items,
  idle,
}: {
  items: AttentionItem[];
  idle: boolean;
}) {
  const asks = items.filter((item) => item.ask);
  const news = items.filter((item) => !item.ask);
  if (items.length === 0) return idle ? <AllCaughtUp /> : null;
  return (
    <>
      {asks.length > 0 && <NeedsYouSection items={asks} />}
      {news.length > 0 && <NewSection items={news} />}
    </>
  );
}
