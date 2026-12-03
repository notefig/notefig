/**
 * Git accounts in React: the accounts, and the user's repositories on
 * them, read again whenever how a remote signs in changes.
 */
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCore } from "@notefig/core/react";

/** Bumps on every credential change anywhere (`"git:credentials-changed"`):
 *  key a read on it to read it again with the new credential. */
export function useCredentialsVersion(): number {
  const { gitAccounts } = useCore();
  return useSyncExternalStore(gitAccounts.subscribe, gitAccounts.version);
}

/** Every covered host's account, signed in or not. */
export function useGitAccounts() {
  const { gitAccounts } = useCore();
  const version = useCredentialsVersion();
  return useQuery({
    queryKey: ["git-accounts", version],
    queryFn: () => gitAccounts.list(),
    enabled: gitAccounts.supported,
    staleTime: Infinity,
    placeholderData: (previous) => previous,
  });
}

/** The user's repositories on the hosts they're signed in to. */
export function useHostRepos() {
  const { gitAccounts } = useCore();
  const version = useCredentialsVersion();
  return useQuery({
    queryKey: ["host-repos", version],
    queryFn: () => gitAccounts.repos(),
    enabled: gitAccounts.supported,
    staleTime: 60_000,
  });
}

/** The accounts on `host`, the default first. */
export function useHostAccounts(host: string) {
  const accounts = useGitAccounts();
  return { ...accounts, data: accounts.data?.filter((account) => account.host === host) };
}

/** The account chosen for the remote `url` (null: the host's default),
 *  read again after any credential change. */
export function useChosenAccount(url: string) {
  const { gitAccounts } = useCore();
  const version = useCredentialsVersion();
  return useQuery({
    queryKey: ["remote-account", url, version],
    queryFn: () => gitAccounts.chosenFor(url),
    enabled: gitAccounts.supported,
    staleTime: Infinity,
    placeholderData: (previous) => previous,
  });
}
