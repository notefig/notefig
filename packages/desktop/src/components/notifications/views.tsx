/**
 * Each notification kind's view, by kind: every kind has a row (the type
 * says so), drawn as a toast (./notification-toasts).
 */
import type { ComponentType, ReactNode } from "react";
import type { NotificationKindId, NotificationRow } from "@/modules/notifications";
import { AttentionNotification } from "@/components/attention/attention-notification";
export interface NotificationViewProps {
  row: NotificationRow;
  /** The toast's ×, for the view's header. */
  trailing: ReactNode;
  className: string;
}

const VIEWS: Record<NotificationKindId, ComponentType<NotificationViewProps>> = {
  // What sessions and widget rounds say reads as Everything reads it.
  "agent:permission": AttentionNotification,
  "agent:session": AttentionNotification,
  "prompt-round": AttentionNotification,
};

export function NotificationView(props: NotificationViewProps) {
  // Rows outlive a version: one of a kind this build no longer has shows
  // nothing rather than failing.
  const View = VIEWS[props.row.kind] as (typeof VIEWS)[NotificationKindId] | undefined;
  return View ? <View {...props} /> : null;
}
