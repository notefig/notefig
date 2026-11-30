/**
 * The workspace's Remote tool in the sidebar: where it syncs, how it signs
 * in, and sync itself — turning it on (or not, on this device), the
 * question it stops on, turning it off.
 *
 * Laid out like the sidebar's other tools (Sessions): a tool bar with the
 * state on the left and its actions on the right (sync now, and the ways
 *  out in a menu); the repository, branch and sign-in, stacked; then one message — what
 * the state means, or what to fix — and at most two small buttons under
 * it. Every state keeps that order, so nothing jumps between them. Under
 * it all, while there are any, the text of yours a merge replaced.
 *
 * One snapshot drives it (`useSyncState`), and the credential is one query
 * each change replaces in place, so switching never flashes.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { GitBranch, MoreHorizontal, RefreshCw } from "lucide-react";
import { Button } from "@notefig/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@notefig/ui/dropdown-menu";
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
import { isSshRemote, remoteLabel } from "@notefig/git";
import { SidebarSeparator, ToolBar } from "@/components/editor/tool-bar";
import type { SyncOverwrite, SyncState, WorkspaceSync } from "@/modules/sync";
import { useSyncState } from "@/modules/sync/react";
import { PeerDots } from "./peer-dots";
import { Link, Small, useAction, type Runner } from "./controls";
import { RemoteCredential } from "./credential";
import { PublishForm } from "./publish-form";
import { lookOf, statusOf } from "./sync-look";

/** The focused workspace's Remote tool. */
export function RemotePanel({ workspacePath }: { workspacePath: string }) {
  const { t } = useTranslation();
  const state = useSyncState(workspacePath);
  const sync = useWorkspaceModule(workspacePath, "sync");
  // Read the repo's remote when the tool opens, for a project not syncing yet.
  useEffect(() => void sync?.inspect(), [sync]);
  if (!sync)
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t("syncUnsupported")}
      </p>
    );
  return <SyncPanel sync={sync} state={state} />;
}

export function SyncPanel({
  sync,
  state,
}: {
  sync: WorkspaceSync;
  state: SyncState;
}) {
  const action = useAction();
  const usable = state.setup !== "unavailable" && state.remote !== null;
  return (
    <div
      data-sync-panel={statusOf(state)}
      className="flex h-full min-h-0 flex-col"
    >
      <StateBar sync={sync} state={state} action={action} />
      <div className="flex-1 space-y-3 overflow-y-auto px-3 py-2 text-xs">
        {usable && <RemoteRows sync={sync} state={state} />}
        {usable && <SidebarSeparator className="mx-0" />}
        {state.setup === "unpublished" ? (
          <PublishForm sync={sync} />
        ) : (
          <Message state={state} error={action.error}>
            {usable && <Actions sync={sync} state={state} action={action} />}
          </Message>
        )}
        {state.overwritten.length > 0 && (
          <>
            <SidebarSeparator className="mx-0" />
            <Overwritten sync={sync} items={state.overwritten} />
          </>
        )}
      </div>
    </div>
  );
}

/** The state, and while on, sync now and the ways out. */
function StateBar({
  sync,
  state,
  action,
}: {
  sync: WorkspaceSync;
  state: SyncState;
  action: Runner;
}) {
  const { t } = useTranslation();
  const look = lookOf(state);
  const Icon = look.icon;
  const on = state.setup === "on";
  // A stop waits for its way on, under the message; sync now does nothing then.
  const stuck =
    state.fault === "auth-error" ||
    state.fault === "diverged" ||
    state.fault === "paused";
  return (
    <ToolBar className="justify-between">
      <span className="flex min-w-0 items-center gap-1.5 px-1 text-xs">
        <Icon
          className={cn(
            "size-3.5 shrink-0",
            look.tone ?? "text-muted-foreground",
            look.spin && "animate-spin",
          )}
        />
        <span className="truncate">{t(look.label)}</span>
      </span>
      {on && (
        <span className="flex shrink-0 items-center gap-0.5">
          {!stuck && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-muted-foreground [&_svg]:size-3.5"
              title={t("syncNow")}
              aria-label={t("syncNow")}
              disabled={action.busy !== null}
              onClick={() => void action.run("now", () => sync.syncNow())}
            >
              <RefreshCw
                className={cn(action.busy === "now" && "animate-spin")}
              />
            </Button>
          )}
          <LeaveMenu sync={sync} action={action} />
        </span>
      )}
    </ToolBar>
  );
}

/** Stopping here, and turning off for everyone (confirmed in a dialog). */
function LeaveMenu({ sync, action }: { sync: WorkspaceSync; action: Runner }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground [&_svg]:size-3.5"
            title={t("syncMore")}
            aria-label={t("syncMore")}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() => void action.run("decline", () => sync.decline())}
          >
            {t("syncStopHere")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => setConfirming(true)}
          >
            {t("syncTurnOff")}…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("syncTurnOffTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("syncTurnOffDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                void action.run("turnOff", () => sync.turnOffForEveryone())
              }
            >
              {t("syncTurnOff")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Where it syncs (repository, then branch) and how it signs in, stacked
 *  so a narrow sidebar never squeezes them into columns. */
function RemoteRows({
  sync,
  state,
}: {
  sync: WorkspaceSync;
  state: SyncState;
}) {
  const { t } = useTranslation();
  const remote = state.remote!;
  return (
    <div data-sync-remote="" className="space-y-2">
      <div className="min-w-0 space-y-0.5">
        <div
          className="truncate"
          title={remote.url}
          aria-label={t("syncRepository")}
        >
          {remoteLabel(remote.url)}
        </div>
        <div
          className="flex min-w-0 items-center gap-1 text-muted-foreground"
          aria-label={t("syncBranch")}
        >
          <GitBranch className="size-3 shrink-0" />
          <span className="truncate">{remote.branch}</span>
        </div>
        {state.peers.length > 0 && (
          <div
            data-sync-peers=""
            className="flex min-w-0 items-center gap-1 text-muted-foreground"
            aria-label={t("syncPeers")}
          >
            <PeerDots peers={state.peers} />
            <span className="truncate">
              {state.peers
                .map((peer) => `${peer.name ?? t("syncUnnamedPeer")}${peer.cursor ? ` (${peer.cursor.path.split("/").pop()})` : ""}`)
                .join(", ")}
            </span>
          </div>
        )}
      </div>
      <div className="text-muted-foreground" aria-label={t("syncSignIn")}>
        {isSshRemote(remote.url) ? (
          t("syncCredential-ssh")
        ) : (
          <RemoteCredential
            url={remote.url}
            repo={sync.workspacePath}
            // Carry on if sync stopped for it.
            onChanged={() => state.fault === "auth-error" && sync.resume()}
          />
        )}
      </div>
    </div>
  );
}

/** What the state means, or what to fix; what an action hit; and the
 *  buttons, in that order. */
function Message({
  state,
  error,
  children,
}: {
  state: SyncState;
  error: string | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const text = messageOf(state, t);
  const problem =
    state.setup === "on" &&
    (state.fault === "diverged" || state.fault === "auth-error");
  return (
    <div className="space-y-2">
      {text && (
        <p
          className={cn(
            "leading-snug",
            problem ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {text}
        </p>
      )}
      {error && <p className="leading-snug text-destructive">{error}</p>}
      {children}
    </div>
  );
}

function messageOf(state: SyncState, t: TFunction): string | null {
  switch (state.setup) {
    case "unavailable":
      return state.reason ?? t("syncNotARepository");
    case "unpublished":
      return null;
    case "off":
      return t("syncOffDescription");
    case "ask":
      return t("syncAskDescription");
    case "declined":
      return t("syncDeclinedDescription");
  }
  if (state.fault === "paused" && state.summary) {
    const { localFiles, remoteFiles, people, since } = state.summary;
    return t("syncPausedSummary", {
      local: localFiles.length,
      remote: remoteFiles.length,
      when: since ? new Date(since).toLocaleString() : t("syncNever"),
      people: people.join(", ") || t("syncSomeone"),
    });
  }
  return state.fault ? state.detail : null;
}

/** What carries on from here: turning on (or not now), or, from a stop,
 *  what resumes. Running sync needs nothing here (sync now is in the bar). */
function actionsOf(
  sync: WorkspaceSync,
  state: SyncState,
): { key: string; label: string; run: () => unknown }[] {
  if (state.setup === "off" || state.setup === "declined")
    return [{ key: "turnOn", label: "syncTurnOn", run: () => sync.turnOn() }];
  if (state.setup === "ask") {
    return [
      { key: "turnOn", label: "syncTurnOnHere", run: () => sync.turnOn() },
      { key: "decline", label: "syncNotNow", run: () => sync.decline() },
    ];
  }
  // A stop waits on the user, and `syncNow` does nothing until `resume`.
  if (state.fault === "diverged")
    return [{ key: "takeRemote", label: "syncTakeRemote", run: () => sync.takeRemote() }];
  if (state.fault === "auth-error")
    return [{ key: "resume", label: "syncRetry", run: () => sync.resume() }];
  if (state.fault === "paused")
    return [{ key: "resume", label: "syncGoOn", run: () => sync.resume() }];
  return [];
}

function Actions({
  sync,
  state,
  action,
}: {
  sync: WorkspaceSync;
  state: SyncState;
  action: Runner;
}) {
  const { t } = useTranslation();
  const actions = actionsOf(sync, state);
  if (actions.length === 0) return null;
  return (
    <div data-sync-actions="" className="flex flex-wrap items-center gap-1.5">
      {actions.map(({ key, label, run }) => (
        <Small
          key={key}
          busy={action.busy === key}
          disabled={action.busy !== null}
          onClick={() => void action.run(key, run)}
        >
          {t(label)}
        </Small>
      ))}
    </div>
  );
}

/** The text of yours a merge replaced with a newer edit, newest first,
 *  each with where this device keeps it. */
function Overwritten({
  sync,
  items,
}: {
  sync: WorkspaceSync;
  items: SyncOverwrite[];
}) {
  const { t } = useTranslation();
  return (
    <div data-sync-overwritten="" className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-muted-foreground">
          {t("syncOverwritten", { count: items.length })}
        </span>
        <Link onClick={() => sync.dismissOverwritten()}>{t("syncDismiss")}</Link>
      </div>
      <ul className="space-y-2">
        {[...items].reverse().map((item, i) => (
          <li key={i} className="min-w-0 space-y-0.5">
            <div className="truncate text-muted-foreground" title={item.path}>
              {item.path}
            </div>
            <div className="line-clamp-4 whitespace-pre-wrap break-words select-text">
              {item.text ?? t("syncOverwrittenFile")}
            </div>
            <div
              className="truncate font-mono text-[0.625rem] text-muted-foreground select-text"
              title={item.recovery}
            >
              {t("syncOverwrittenKept", { recovery: item.recovery })}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
