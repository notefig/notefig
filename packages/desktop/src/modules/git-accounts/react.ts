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
