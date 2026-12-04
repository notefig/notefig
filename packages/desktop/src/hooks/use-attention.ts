/**
 * Live `deriveAttention` (utils/attention.ts) over the collections: tasks,
 * rounds, running turns, pending permissions, the open set and the seen
 * ledger.
 */
import { useMemo } from "react";
import { useLiveQuery, eq } from "@tanstack/react-db";
import { useSeen } from "@/modules/seen/react";
import { useOpenWorkspaces } from "@/modules/workspaces/react";
import { deriveAttention, type Attention } from "@/utils/attention";
import { useCore } from "@notefig/core/react";

export function useAttention(): Attention {
  const { agentStore: store, promptRounds } = useCore();
  const roundRows = promptRounds.collection;
  const { data: tasks = [] } = useLiveQuery((q) =>
    q.from({ task: store.tasks }),
  );
  const { data: rounds = [] } = useLiveQuery((q) =>
    q.from({ round: roundRows }),
  );
  const { data: turns = [] } = useLiveQuery((q) => q.from({ turn: store.turns }));
  const { data: pendingPermissions = [] } = useLiveQuery((q) =>
    q
      .from({ req: store.permissionRequests })
      .where(({ req }) => eq(req.status, "pending")),
  );
  const openWorkspaces = useOpenWorkspaces();
  const seen = useSeen();
  return useMemo(
    () =>
      deriveAttention({
        tasks,
        rounds,
        runningTurns: turns.filter((turn) => turn.status === "running"),
        settledTurns: turns.filter(
          (turn) => turn.status === "completed" || turn.status === "error",
        ),
        openWorkspaceKeys: new Set(openWorkspaces.map((row) => row.key)),
        pendingPermissions,
        seen,
      }),
    [tasks, rounds, turns, openWorkspaces, pendingPermissions, seen],
  );
}
