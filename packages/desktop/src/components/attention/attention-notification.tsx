/**
 * The view of a notification about agent work (a session's, a widget
 * round's): its attention item, as a card or a pill.
 */
import { useAttention } from "@/hooks/use-attention";
import type { NotificationViewProps } from "@/components/notifications/views";
import { AttentionNotificationItem } from "./attention-item";

export function AttentionNotification({ row, trailing, className }: NotificationViewProps) {
  const item = useAttention().items.find((item) => item.id === row.id);
  return item ? (
    <AttentionNotificationItem item={item} trailing={trailing} className={className} />
  ) : null;
}
