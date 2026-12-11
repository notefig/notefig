import type { AgentPermissionRequestRow } from "@notefig/shared/agent";
import { PermissionChips } from "@notefig/widgets";
import { useCore } from "@notefig/core/react";

/**
 * A session's permission request answered where it is listed (the
 * attention card, a place's line): its options, or the session's
 * permissions set to auto, a size down from the widget's chips.
 */
export function SessionPermissionChips({
  taskId,
  request,
}: {
  taskId: string;
  request: AgentPermissionRequestRow;
}) {
  const { agents } = useCore();
  const task = agents.task(taskId);
  return (
    <PermissionChips
      request={request}
      className="min-w-0 max-w-full px-1.5 text-[0.6875rem]"
      onAnswer={(optionId) =>
        task.respondPermission(request.id, {
          outcome: { outcome: "selected", optionId },
        })
      }
      onAuto={() => task.autoApprove()}
    />
  );
}
