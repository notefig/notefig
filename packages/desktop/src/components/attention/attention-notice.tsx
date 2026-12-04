/**
 * The notification at the foot of the sidebar: the newest of what needs
 * attention, wherever the user is (any tool but Everything, which lists it
 * all). It is Needs attention's own items, not a record of its own — what
 * arrived since the user last hid it. An ask arrives as its card,
 * answerable here, with the newest finished turn as a faded line above it;
 * with no ask, that line is the notification. Opening an item is seeing it,
 * so it leaves; × hides the notification until something newer arrives,
 * and the items stay in Needs attention (hiding isn't seeing). One
 * timestamp is all it keeps.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, X } from "lucide-react";
import { useAttention } from "@/hooks/use-attention";
import { useKv } from "@/modules/kv/react";
import type { AttentionItem } from "@/utils/attention";
import { cn } from "@notefig/ui/utils";
import { AttentionCard, AttentionPill } from "./attention-item";
import { ARRIVE_CLASS } from "./attention-sections";

/** An item's identity across renders: its place and its turn. */
const keyOf = (item: AttentionItem) =>
  `${item.target.kind}:${item.taskId}:${item.turnId}`;

const NOTICE_NAMESPACE = "attentionNotice";
const HIDDEN_AT = "hiddenAt";

const PAGER_BUTTON =
  "flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground";

export function AttentionNotice() {
  const { items } = useAttention();
  const { values, set } = useKv<number>(NOTICE_NAMESPACE);
  const hiddenAt = values[HIDDEN_AT] ?? 0;
  const shown = items.filter((item) => item.since > hiddenAt);
  // The page stepped to holds while the newest item (asks first, the head of
  // what the pager steps through) is the one it was stepped from; something
  // newer arriving brings the notification back to the front.
  const head = shown[0] ? keyOf(shown[0]) : "";
  const [page, setPage] = useState({ head, index: 0 });
  return (
    <AttentionNoticeView
      items={shown}
      index={page.head === head ? page.index : 0}
      onStep={(index) => setPage({ head, index })}
      onHide={() => set(HIDDEN_AT, Date.now())}
    />
  );
}

/** The notification for `items` (what arrived since it was last hidden,
 *  asks first): nothing when there is nothing. */
export function AttentionNoticeView({
  items,
  index,
  onStep,
  onHide,
}: {
  items: AttentionItem[];
  index: number;
  onStep: (index: number) => void;
  onHide: () => void;
}) {
  const { t } = useTranslation();
  const asks = items.filter((item) => item.ask);
  const news = items.filter((item) => !item.ask);
  // What the pager steps through: the asks while there are any.
  const paged = asks.length > 0 ? asks : news;
  if (paged.length === 0) return null;

  const at = index % paged.length;
  const item = paged[at];
  const pager = (
    <span className="flex shrink-0 items-center gap-0.5 text-[0.65625rem] text-muted-foreground">
      {paged.length > 1 && (
        <>
          <span className="px-0.5 tabular-nums">
            {t("attentionNoticeCount", { index: at + 1, count: paged.length })}
          </span>
          <button
            type="button"
            aria-label={t("attentionNext")}
            onClick={(event) => {
              event.stopPropagation();
              onStep(at + 1);
            }}
            className={PAGER_BUTTON}
          >
            <ChevronRight className="size-3" />
          </button>
        </>
      )}
      <button
        type="button"
        aria-label={t("attentionNoticeHide")}
        title={t("attentionNoticeHide")}
        onClick={(event) => {
          event.stopPropagation();
          onHide();
        }}
        className={PAGER_BUTTON}
      >
        <X className="size-3" />
      </button>
    </span>
  );

  return (
    <div
      data-attention-notice
      className="flex shrink-0 flex-col gap-1.5 px-1.5 pb-1.5 pt-2"
    >
      {asks.length > 0 ? (
        <>
          {news[0] && (
            <AttentionPill
              key={keyOf(news[0])}
              item={news[0]}
              className="opacity-75"
            />
          )}
          <AttentionCard
            // A new item, or the pager stepping, arrives afresh.
            key={keyOf(item)}
            item={item}
            trailing={pager}
            className={cn(
              "bg-popover shadow-[0_10px_28px_rgba(0,0,0,0.45)]",
              ARRIVE_CLASS,
            )}
          />
        </>
      ) : (
        <AttentionPill
          key={keyOf(item)}
          item={item}
          trailing={pager}
          className={cn(
            "bg-popover shadow-[0_6px_18px_rgba(0,0,0,0.4)]",
            ARRIVE_CLASS,
          )}
        />
      )}
    </div>
  );
}
