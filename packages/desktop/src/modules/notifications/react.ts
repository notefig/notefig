/**
 * The notifications from React.
 */
import { useLiveQuery } from "@tanstack/react-db";
import { useCore } from "@notefig/core/react";
import { isShown, type NotificationRow } from "./notifications";

/** What the notification shows, live: nothing hidden, asks first, then
 *  newest first. */
export function useShownNotifications(): NotificationRow[] {
  const { collection } = useCore().notifications;
  const { data = [] } = useLiveQuery((q) => q.from({ notification: collection }));
  return data
    .filter(isShown)
    .sort((a, b) => Number(b.urgency === "ask") - Number(a.urgency === "ask") || b.at - a.at);
}
