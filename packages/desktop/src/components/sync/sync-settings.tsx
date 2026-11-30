/**
 * Settings → (project) → Sync: the focused project's remote and its sync,
 * in Settings like Obsidian's Sync pane and GitHub Desktop's repository
 * settings, not in the sidebar. The state and "sync now" sit in the
 * section's header; then a row each for where it syncs, how it signs in,
 * and whether this device syncs; what a stop needs, under them; the text
 * a merge replaced; and turning it off for everyone, last, confirmed.
 *
 * A folder with no remote gets the publish form instead; one that isn't a
 * git repository, or the web, says why there's nothing here.
 *
 * One snapshot drives it (`useSyncState`); the sign-in is read through
 * the project's git remote (`useRemoteCredential`).
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { GitBranch, RefreshCw } from "lucide-react";
import { Button } from "@notefig/ui/button";
import { Switch } from "@notefig/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@notefig/ui/alert-dialog";
import { cn } from "@notefig/ui/utils";
import { useWorkspaceModule } from "@notefig/core/react";
import { remoteLabel } from "@notefig/git";
import { SettingRow, SettingsSectionActions } from "@/components/editor/settings-section";
import { Link, SettingsButton } from "@/components/ui/quiet-controls";
import { useAction, type Runner } from "@/hooks/use-action";
import type { SyncOverwrite, SyncState, WorkspaceSync } from "@/modules/sync";
import { useSyncState } from "@/modules/sync/react";
import { PeerDots } from "./peer-dots";
import { ProjectCredential } from "./project-credential";
import { PublishForm } from "./publish-form";
import { lookOf, statusOf } from "./sync-look";

/** The project's Sync section. */
export function SyncSettings({ workspacePath }: { workspacePath: string }) {
  const { t } = useTranslation();
  const state = useSyncState(workspacePath);
  const sync = useWorkspaceModule(workspacePath, "sync");
  // Read the repo's remote when it's shown, for a project not syncing yet.
  useEffect(() => void sync?.inspect(), [sync]);
  if (!sync) return <p className="text-sm text-muted-foreground">{t("syncUnsupported")}</p>;
  return <ProjectSync sync={sync} state={state} />;
}

export function ProjectSync({ sync, state }: { sync: WorkspaceSync; state: SyncState }) {
  const { t } = useTranslation();
  const action = useAction();
  const usable = state.setup !== "unavailable" && state.remote !== null;
  return (
    <div data-sync-settings={statusOf(state)} className="space-y-1">
      <StateBadge sync={sync} state={state} action={action} />
      {state.setup === "unavailable" && (
        <p className="text-sm text-muted-foreground">{state.reason ?? t("syncNotARepository")}</p>
      )}
      {state.setup === "unpublished" && <PublishForm sync={sync} />}
      {usable && (
        <>
          <RemoteRow state={state} />
          <ProjectCredential
            workspacePath={sync.workspacePath}
            url={state.remote!.url}
            // Carry on if sync stopped for it.
            onChanged={() => state.fault === "auth-error" && void sync.resume()}
          />
          <DeviceRow sync={sync} state={state} action={action} />
          <Stop sync={sync} state={state} action={action} />
          {action.error && <p className="text-sm text-destructive">{action.error}</p>}
          {state.overwritten.length > 0 && <Overwritten sync={sync} items={state.overwritten} />}
          {state.setup !== "off" && <TurnOffRow sync={sync} action={action} />}
        </>
      )}
    </div>
  );
}

/** The state, in the section's header, and while on, sync now. */
function StateBadge({ sync, state, action }: { sync: WorkspaceSync; state: SyncState; action: Runner }) {
  const { t } = useTranslation();
  const look = lookOf(state);
  const Icon = look.icon;
  // A stop waits for its way on, below; sync now does nothing then.
  const running = state.setup === "on" && !["auth-error", "diverged", "paused"].includes(state.fault ?? "");
  if (state.setup === "unavailable" || state.setup === "unpublished") return null;
  return (
    <SettingsSectionActions>
      <span data-sync-state="" className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Icon className={cn("h-4 w-4", look.tone, look.spin && "animate-spin")} />
        {t(look.label)}
      </span>
      {running && (
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground"
          title={t("syncNow")}
          aria-label={t("syncNow")}
          disabled={action.busy !== null}
          onClick={() => void action.run("now", () => sync.syncNow())}
        >
          <RefreshCw className={cn("h-4 w-4", action.busy === "now" && "animate-spin")} />
        </Button>
      )}
    </SettingsSectionActions>
  );
}

/** Where it syncs: the repository, its branch, and who else is on it now. */
function RemoteRow({ state }: { state: SyncState }) {
  const { t } = useTranslation();
  const remote = state.remote!;
  return (
    <div data-sync-remote="" className="py-2">
      <h3 className="text-sm font-medium">{t("syncRepository")}</h3>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
        <span className="truncate" title={remote.url} aria-label={t("syncRepository")}>
          {remoteLabel(remote.url)}
        </span>
        <span className="flex items-center gap-1" aria-label={t("syncBranch")}>
          <GitBranch className="h-3.5 w-3.5 shrink-0" />
          {remote.branch}
        </span>
      </div>
      {state.peers.length > 0 && (
        <div data-sync-peers="" className="mt-1 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground" aria-label={t("syncPeers")}>
          <PeerDots peers={state.peers} />
          <span className="truncate">
            {t("syncPeers")}:{" "}
            {state.peers
              .map((peer) => `${peer.name ?? t("syncUnnamedPeer")}${peer.cursor ? ` (${peer.cursor.path.split("/").pop()})` : ""}`)
              .join(", ")}
          </span>
        </div>
      )}
    </div>
  );
}

/** Whether this device syncs: a switch, once the project syncs; turning
 *  sync on for the project, while it doesn't. */
function DeviceRow({ sync, state, action }: { sync: WorkspaceSync; state: SyncState; action: Runner }) {
  const { t } = useTranslation();
  if (state.setup === "off") {
    return (
      <SettingRow title={t("syncProject")} description={t("syncOffDescription")}>
        <SettingsButton busy={action.busy === "turnOn"} disabled={action.busy !== null} onClick={() => void action.run("turnOn", () => sync.turnOn())}>
          {t("syncTurnOn")}
        </SettingsButton>
      </SettingRow>
    );
  }
  const on = state.setup === "on";
  return (
    <SettingRow title={t("syncTurnOnHere")} description={deviceMessage(state, t)}>
      <Switch
        aria-label={t("syncTurnOnHere")}
        checked={on}
        disabled={action.busy !== null}
        onCheckedChange={(next) => void action.run(next ? "turnOn" : "decline", () => (next ? sync.turnOn() : sync.decline()))}
      />
    </SettingRow>
  );
}

function deviceMessage(state: SyncState, t: TFunction): string {
  if (state.setup === "ask") return t("syncAskDescription");
  if (state.setup === "declined") return t("syncDeclinedDescription");
  return t("syncOnDescription");
}

/** What carries on from a stop, under what it is. */
function stopOf(sync: WorkspaceSync, state: SyncState, t: TFunction) {
  if (state.setup !== "on" || !state.fault) return null;
  if (state.fault === "paused" && state.summary) {
    const { localFiles, remoteFiles, people, since } = state.summary;
    const text = t("syncPausedSummary", {
      local: localFiles.length,
      remote: remoteFiles.length,
      when: since ? new Date(since).toLocaleString() : t("syncNever"),
      people: people.join(", ") || t("syncSomeone"),
    });
    return { text, problem: false, key: "resume", label: "syncGoOn", run: () => sync.resume() };
  }
  const text = state.detail ?? "";
  // A stop waits on the user, and `syncNow` does nothing until `resume`.
  if (state.fault === "diverged") return { text, problem: true, key: "takeRemote", label: "syncTakeRemote", run: () => sync.takeRemote() };
  if (state.fault === "auth-error") return { text, problem: true, key: "resume", label: "syncRetry", run: () => sync.resume() };
  return text ? { text, problem: false, key: null, label: null, run: null } : null;
}

function Stop({ sync, state, action }: { sync: WorkspaceSync; state: SyncState; action: Runner }) {
  const { t } = useTranslation();
  const stop = stopOf(sync, state, t);
  if (!stop) return null;
  return (
    <div
      data-sync-stop=""
      className={cn(
        "space-y-2 rounded-md border px-3 py-2.5 text-sm",
        stop.problem ? "border-destructive/40 text-destructive" : "border-border text-muted-foreground",
      )}
    >
      <p className="leading-snug">{stop.text}</p>
      {stop.key && (
        <SettingsButton busy={action.busy === stop.key} disabled={action.busy !== null} onClick={() => void action.run(stop.key!, stop.run!)}>
          {t(stop.label!)}
        </SettingsButton>
      )}
    </div>
  );
}

/** Turning sync off for everyone, confirmed: it's committed to the project. */
function TurnOffRow({ sync, action }: { sync: WorkspaceSync; action: Runner }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <SettingRow title={t("syncTurnOff")} description={t("syncTurnOffDescription")}>
        <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => setConfirming(true)}>
          {t("syncTurnOffButton")}
        </Button>
      </SettingRow>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("syncTurnOffTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("syncTurnOffDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void action.run("turnOff", () => sync.turnOffForEveryone())}>
              {t("syncTurnOff")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The text of yours a merge replaced with a newer edit, newest first,
 *  each with where this device keeps it. */
function Overwritten({ sync, items }: { sync: WorkspaceSync; items: SyncOverwrite[] }) {
  const { t } = useTranslation();
  return (
    <div data-sync-overwritten="" className="space-y-2 py-2 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-medium">{t("syncOverwritten", { count: items.length })}</h3>
        <Link onClick={() => sync.dismissOverwritten()}>{t("syncDismiss")}</Link>
      </div>
      <ul className="space-y-3">
        {[...items].reverse().map((item, i) => (
          <li key={i} className="min-w-0 space-y-0.5 rounded-md border border-border px-3 py-2">
            <div className="truncate text-xs text-muted-foreground" title={item.path}>
              {item.path}
            </div>
            <div className="line-clamp-4 whitespace-pre-wrap break-words select-text">
              {item.text ?? t("syncOverwrittenFile")}
            </div>
            <div className="truncate font-mono text-xs text-muted-foreground select-text" title={item.recovery}>
              {t("syncOverwrittenKept", { recovery: item.recovery })}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
