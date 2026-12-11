import { PermissionAsk } from "@notefig/widgets";
import { usePendingPermissions } from "@/modules/agents/react";
import { useCore } from "@notefig/core/react";

/**
 * The session's oldest pending permission request, over its composer: the
 * prompt widget's own ask (what the agent wants to do, the harness's
 * options as choice chips), in a card. Answering settles the promise the
 * ACP client is awaiting, through the task's respondPermission.
 */
export function PermissionCard({ taskId }: { taskId: string }) {
  const { agents } = useCore();
  const pending = usePendingPermissions(taskId);
  // Ids sort chronological; the hook returns oldest-first.
  const head = pending[0];
  if (!head) return null;
  return (
    // Muted tint over an opaque bg-background (gradient-image trick): the
    // card floats in the composer overlay, so a translucent bg would let
    // transcript entries underneath show through it.
    <div className="rounded-lg border border-border bg-background bg-gradient-to-b from-muted/40 to-muted/40 p-3">
      <PermissionAsk
        request={head}
        pending={pending.length}
        onAnswer={(optionId) =>
          agents.task(taskId).respondPermission(head.id, {
            outcome: { outcome: "selected", optionId },
          })
        }
        onAuto={() => agents.task(taskId).autoApprove()}
      />
    </div>
  );
}
