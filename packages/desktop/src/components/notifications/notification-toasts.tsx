/**
 * Notifications as toasts: each one the notifications module announces
 * (`notifications:arrived`) shows as its kind's view (./views) in the
 * app's toaster, which stacks them. News and errors leave on their own;
 * an ask stays until it is answered or dismissed. One leaves, too, when
 * its notification does (answered, seen), and when what it is about comes
 * in front: its own tab, or the sidebar's Everything, which lists it all.
 */
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { useCore } from "@notefig/core/react";
import type { NotificationRow } from "@/modules/notifications";
import { NotificationView } from "./views";

/** How long news and errors show. */
const NEWS_MS = 10_000;

export function NotificationToasts({
  activeTabId,
  sidebarCollapsed,
  sidebarView,
}: {
  activeTabId: string | null;
  sidebarCollapsed: boolean;
  sidebarView: string;
}) {
  const { hooks, notifications } = useCore();
  const everythingOpen = !sidebarCollapsed && sidebarView === "everything";
  const inFront = (row: NotificationRow) => everythingOpen || row.place === activeTabId;
  // The listeners below outlive a render: they read the latest.
  const inFrontRef = useRef(inFront);
  inFrontRef.current = inFront;

  useEffect(
    () =>
      hooks.on("notifications:arrived", ({ row }) => {
        if (inFrontRef.current(row)) return;
        toast.custom((id) => <NotificationToast row={row} onDismiss={() => toast.dismiss(id)} />, {
          id: row.id,
          duration: row.urgency === "ask" ? Infinity : NEWS_MS,
          // The view is its own surface: none of the toaster's around it.
          className: "border-0! bg-transparent! bg-none shadow-none!",
        });
      }),
    [hooks],
  );

  useEffect(() => {
    const subscription = notifications.collection.subscribeChanges((changes) => {
      for (const change of changes) if (change.type === "delete") toast.dismiss(change.key);
    });
    return () => subscription.unsubscribe();
  }, [notifications]);

  useEffect(() => {
    for (const row of notifications.collection.toArray) {
      if (inFrontRef.current(row)) toast.dismiss(row.id);
    }
  }, [activeTabId, everythingOpen, notifications]);

  return null;
}

/** Past this, a press that lets go is a drag (a swipe), not a click. */
const DRAG_PX = 4;

function NotificationToast({ row, onDismiss }: { row: NotificationRow; onDismiss: () => void }) {
  const { t } = useTranslation();
  const pressedAt = useRef({ x: 0, y: 0 });
  return (
    <div
      data-notification
      className="w-[var(--width)]"
      onPointerDown={(event) => {
        pressedAt.current = { x: event.clientX, y: event.clientY };
      }}
      // The toaster swipes a toast away, and the browser still clicks where
      // the swipe let go: that is not opening it.
      onClickCapture={(event) => {
        const { x, y } = pressedAt.current;
        if (Math.hypot(event.clientX - x, event.clientY - y) > DRAG_PX) event.stopPropagation();
      }}
    >
      <NotificationView
        row={row}
        // No hover: a toast is already in front, and the list's would show through.
        className="bg-popover shadow-[0_10px_28px_rgba(0,0,0,0.45)] hover:border-border/70 hover:bg-popover"
        trailing={
          <button
            type="button"
            aria-label={t("notificationDismiss")}
            title={t("notificationDismiss")}
            onClick={(event) => {
              event.stopPropagation();
              onDismiss();
            }}
            className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        }
      />
    </div>
  );
}
