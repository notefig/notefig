/**
 * A project's remote in React: the credential an HTTPS remote signs in
 * with, read again whenever how remotes sign in changes, and switching it.
 */
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceModule } from "@notefig/core/react";
import { useCredentialsVersion } from "@/modules/git-accounts/react";

/** The credential requests to `url` would use from `workspacePath` (none
 *  while the workspace isn't open), and the module to switch it with. */
export function useRemoteCredential(workspacePath: string, url: string) {
  const gitRemote = useWorkspaceModule(workspacePath, "gitRemote");
  const version = useCredentialsVersion();
  const status = useQuery({
    queryKey: ["remote-credential", workspacePath, url, version],
    queryFn: () => gitRemote!.credential(url),
    enabled: gitRemote !== undefined,
    staleTime: Infinity,
    // Keep showing the old answer while the new one is read: no flash.
    placeholderData: (previous) => previous,
  });
  return { status, gitRemote };
}
