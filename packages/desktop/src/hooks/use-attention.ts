/**
 * Live `attentionOf` (utils/attention.ts): the notifications, joined with
 * the task rows and pending permissions they name.
 */
import { useMemo } from "react";
import { useLiveQuery, eq } from "@tanstack/react-db";
import { attentionOf, type Attention } from "@/utils/attention";
import { useCore } from "@notefig/core/react";

export function useAttention(): Attention {
  const { agentStore: store, notifications } = useCore();
  const { data: rows = [] } = useLiveQuery((q) =>
    q.from({ notification: notifications.collection }),
  );
  const { data: tasks = [] } = useLiveQuery((q) =>
    q.from({ task: store.tasks }),
  );
  const { data: pending = [] } = useLiveQuery((q) =>
    q
      .from({ req: store.permissionRequests })
      .where(({ req }) => eq(req.status, "pending")),
  );
  return useMemo(
    () =>
      attentionOf({
        notifications: rows,
        tasks: new Map(tasks.map((task) => [task.taskId, task])),
        permissions: new Map(pending.map((request) => [request.id, request])),
      }),
    [rows, tasks, pending],
  );
}
