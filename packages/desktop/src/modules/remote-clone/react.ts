/**
 * "Open from remote" in React: the dialog's open state, and the hooks the
 * dialog (`components/remote-clone`) is built from: the user's matching
 * repositories, where a clone goes and what it checks out, and running
 * it, then entering the project.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { isHttpsRemote, isSshRemote } from "@notefig/git";
import { useCore } from "@notefig/core/react";
import type { HostRepo } from "@/adapters/platform-adapter.interface";
import { useOpenProject } from "@/hooks/use-open-project";
import { useCredentialsVersion, useGitAccounts, useHostRepos } from "@/modules/git-accounts/react";
import { path as pathutil } from "@/utils/path";
import { CloneCancelled, repoNameOf, type CloneInput, type CloneJob } from "./remote-clone";

/** Whether the dialog is open, live. */
export function useOpenFromRemoteOpen(): boolean {
  const { remoteClone } = useCore();
  return useSyncExternalStore(remoteClone.subscribe, remoteClone.isOpen);
}

/** `value`, once it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export const isRemoteUrl = (text: string) => isHttpsRemote(text.trim()) || isSshRemote(text.trim());

/** The user's repositories whose name has `text` in it, while it isn't
 *  an address; none once one is picked. */
export function useRepoMatches(text: string, picked: HostRepo | null): { matches: HostRepo[]; any: boolean } {
  const hostRepos = useHostRepos();
  const repos = useMemo(() => (hostRepos.data ?? []).flatMap((listing) => listing.repos), [hostRepos.data]);
  const query = text.trim().toLowerCase();
  const hidden = picked !== null || isRemoteUrl(query);
  const matches = hidden ? [] : repos.filter((repo) => repo.fullName.toLowerCase().includes(query)).slice(0, 50);
  return { matches, any: repos.length > 0 };
}

/**
 * Where a clone of `url` goes and what it would check out: the folder
 * (`<parent>/<repo>`), whether it's free, the remote's branches (read
 * again after a sign-in changes) and the one chosen.
 */
export function useCloneTarget(url: string | null) {
  const { t } = useTranslation();
  const { remoteClone, platform } = useCore();
  const [parent, setParent] = useState<string | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const version = useCredentialsVersion();
  const defaultParent = useQuery({ queryKey: ["remote-clone-parent"], queryFn: () => remoteClone.defaultParent(), staleTime: Infinity });
  const folder = parent ?? defaultParent.data ?? null;
  const dest = url && folder ? pathutil.join(folder, repoNameOf(url)) : null;
  const branches = useQuery({
    queryKey: ["remote-clone-branches", url, dest, version],
    queryFn: () => remoteClone.branches(url!, dest!),
    enabled: dest !== null,
    retry: false,
  });
  const taken = useQuery({ queryKey: ["remote-clone-dest", dest], queryFn: () => remoteClone.checkDest(dest!), enabled: dest !== null });
  // The remote's default branch, until the user picks another.
  useEffect(() => setBranch(null), [url]);
  const chosen = branch ?? branches.data?.head ?? branches.data?.branches[0] ?? null;
  return {
    dest,
    branches,
    taken: taken.data ?? null,
    chosen,
    setBranch,
    ready: chosen !== null && dest !== null && taken.data === null && !branches.isFetching,
    pickParent: async () => {
      const next = await platform.ui.pickDirectory(t("cloneChooseParent"));
      if (next) setParent(next);
    },
  };
}

export type CloneTarget = ReturnType<typeof useCloneTarget>;

/** Picking one of the user's repositories signs its remote in as the
 *  account that listed it, when that isn't the host's default; and which
 *  hosts the user has more than one account on, to name it. */
export function useRepoAccounts() {
  const { gitAccounts } = useCore();
  const accounts = useGitAccounts().data ?? [];
  const defaultOn = (host: string) => accounts.find((account) => account.host === host && account.isDefault)?.login;
  return {
    several: (host: string) => accounts.filter((account) => account.host === host && account.login).length > 1,
    signInAs: (repo: HostRepo) => {
      if (repo.account && repo.account !== defaultOn(repo.host)) void gitAccounts.chooseFor(repo.url, repo.account);
    },
  };
}

/** Clone, then enter the project and sync it here if it syncs. While a
 *  clone runs, the form gives way to its progress. */
export function useStartClone() {
  const core = useCore();
  const openProject = useOpenProject();
  const [job, setJob] = useState<CloneJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Closing the dialog however it closes (Escape, outside) stops a clone
  // still running; one that finished ignores it.
  const running = useRef<CloneJob | null>(null);
  useEffect(() => () => running.current?.cancel(), []);

  const start = async (input: CloneInput) => {
    setError(null);
    const started = core.remoteClone.start(input);
    setJob(started);
    running.current = started;
    const failed = await started.done.then(() => null, (thrown: unknown) => thrown);
    running.current = null;
    if (failed instanceof CloneCancelled) return;
    if (failed) {
      setJob(null);
      setError(failed instanceof Error ? failed.message : String(failed));
      return;
    }
    core.remoteClone.close();
    if (!(await openProject(input.dest))) return;
    // Opening it from its remote is this device's answer: a project that
    // syncs syncs here. If this device can't push, its Sync settings say.
    const sync = core.workspace(input.dest).sync;
    await sync.whenReady();
    if (sync.state().setup === "ask") await sync.turnOn().catch(() => {});
  };
  return { job, error, start };
}
