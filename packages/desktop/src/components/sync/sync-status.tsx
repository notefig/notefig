/**
 * Sync in the status bar, for the focused workspace: its state, at a
 * glance. Pressing it opens the project's Sync settings
 * (`sync-settings.tsx`), where sync is set up and its stops are answered.
 * A project that asks this device asks once, in a snackbar: sync here, or
 * not now.
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { remoteLabel } from "@notefig/git";
import { cn } from "@notefig/ui/utils";
import { useWorkspaceModule } from "@notefig/core/react";
import type { SyncState, WorkspaceSync } from "@/modules/sync";
import { useSyncState } from "@/modules/sync/react";
import { PeerDots, PeersTooltip } from "./peer-dots";
import { lookOf, statusOf } from "./sync-look";

export function SyncStatusCell({ workspacePath, onOpen }: { workspacePath: string | null; onOpen: () => void }) {
  const { t } = useTranslation();
  const state = useSyncState(workspacePath);
  const sync = useWorkspaceModule(workspacePath, "sync");
  useAskOnce(sync, state, onOpen);
  // A folder that isn't a repo, or the web: nothing to show.
  if (!sync || (state.setup === "unavailable" && !state.reason)) return null;
  const look = lookOf(state);
  const Icon = look.icon;
  return (
    <PeersTooltip peers={state.peers}>
      <button
        type="button"
        data-testid="sync-status"
        data-sync-status={statusOf(state)}
        className={cn("flex items-center gap-1.5 hover:text-foreground", state.setup === "off" && "opacity-60")}
        onClick={onOpen}
      >
        <Icon className={cn("h-3.5 w-3.5", look.tone, look.spin && "animate-spin")} />
        <span>{t(look.label)}</span>
        <OverwrittenDot count={state.overwritten.length} />
        <PeerDots peers={state.peers} />
      </button>
    </PeersTooltip>
  );
}

/** A project that syncs asks this device once, when it opens, in a
 *  snackbar: sync here, or not now. A turn-on that fails opens Sync
 *  settings, which say why. The snackbar's id is the project's, so it
 *  never stacks up. */
function useAskOnce(sync: WorkspaceSync | undefined, state: SyncState, onFail: () => void) {
  const { t } = useTranslation();
  const asking = state.setup === "ask" ? (state.remote?.url ?? "") : null;
  useEffect(() => {
    if (asking === null || !sync) return;
    const id = `sync-ask:${sync.workspacePath}`;
    toast(t("syncAskTitle", { repo: remoteLabel(asking) }), {
      id,
      description: t("syncAskToast"),
      duration: Infinity,
      action: { label: t("syncTurnOnHere"), onClick: () => void sync.turnOn().catch(onFail) },
      cancel: { label: t("syncNotNow"), onClick: () => void sync.decline() },
    });
    return () => void toast.dismiss(id);
  }, [asking, sync, onFail, t]);
}

/** Some of the user's text was replaced by a merge: Sync settings list it. */
function OverwrittenDot({ count }: { count: number }) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return <span data-sync-overwritten-dot="" className="size-1.5 rounded-full bg-warning" aria-label={t("syncOverwrittenDot")} />;
}
