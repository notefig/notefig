/**
 * The notification: on the right of the dock, the newest of what the
 * notifications module keeps (asks first), wherever the user is — except
 * with the sidebar open on Everything, which lists it all. Each shows as
 * its kind's view (./views); this frame is the same for all: the arrive,
 * "1 of 3" with a step to the next, and × to hide one until something
 * newer arrives under it (it stays listed in Everything: hiding isn't
 * seeing). Opening one is seeing it, so it leaves.
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, X } from "lucide-react";
import { useCore } from "@notefig/core/react";
import { cn } from "@notefig/ui/utils";
import { useShownNotifications } from "@/modules/notifications/react";
import { ARRIVE_CLASS } from "@/components/attention/attention-sections";
import { NotificationView } from "./views";

/** What a kind's view is handed besides its notification. */
export interface NotificationFrame {
  /** The pager and ×, for the view's header. */
  trailing: ReactNode;
  className: string;
}

/** One notification, as the frame steps through them. */
export interface StackEntry {
  id: string;
  render: (frame: NotificationFrame) => ReactNode;
}

const PAGER_BUTTON =
  "flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground";

export function NotificationStack({
  activeTabId,
  sidebarCollapsed,
  sidebarView,
}: {
  activeTabId: string | null;
  sidebarCollapsed: boolean;
  sidebarView: string;
}) {
  const rows = useShownNotifications().filter((row) => row.place !== activeTabId);
  const { notifications } = useCore();
  // The page stepped to holds while the newest one is the one it was
  // stepped from; something newer brings the notification to the front.
  const head = rows[0]?.id ?? "";
  const [page, setPage] = useState({ head, index: 0 });
  // Everything, open, lists what the notification would say.
  if (!sidebarCollapsed && sidebarView === "everything") return null;
  return (
    <div className="absolute end-3 top-11 z-30">
      <NotificationStackView
        entries={rows.map((row) => ({
          id: row.id,
          render: (frame) => <NotificationView row={row} {...frame} />,
        }))}
        index={page.head === head ? page.index : 0}
        onStep={(index) => setPage({ head, index })}
        onHide={(id) => notifications.hide(id)}
      />
    </div>
  );
}

/** The frame around `entries` (asks first): nothing when there are none. */
export function NotificationStackView({
  entries,
  index,
  onStep,
  onHide,
}: {
  entries: StackEntry[];
  index: number;
  onStep: (index: number) => void;
  onHide: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (entries.length === 0) return null;
  const at = index % entries.length;
  const entry = entries[at]!;
  const trailing = (
    <span className="flex shrink-0 items-center gap-0.5 text-[0.65625rem] text-muted-foreground">
      {entries.length > 1 && (
        <>
          <span className="px-0.5 tabular-nums">
            {t("attentionNoticeCount", { index: at + 1, count: entries.length })}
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
          onHide(entry.id);
        }}
        className={PAGER_BUTTON}
      >
        <X className="size-3" />
      </button>
    </span>
  );
  return (
    <div data-notification className="w-80 max-w-full">
      {/* A new one, or a step, arrives afresh. */}
      <div key={entry.id}>
        {entry.render({
          trailing,
          className: cn("bg-popover shadow-[0_10px_28px_rgba(0,0,0,0.45)]", ARRIVE_CLASS),
        })}
      </div>
    </div>
  );
}
