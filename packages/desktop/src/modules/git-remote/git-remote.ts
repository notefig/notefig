/**
 * `core.workspace(ws).gitRemote`: push and pull the checked-out branch when
 * asked (the command palette), in the git worker, and how the project's
 * remotes sign in: the credential in use, and a token of the project's own
 * in place of the user's Git accounts. Nothing runs otherwise.
 *
 * What a pull changes reaches open editors the way a terminal `git pull`
 * does: through the file watcher.
 */
import { defineModule } from "@notefig/core";
import { GitError, isHttpsRemote, isSshRemote, remoteHost, remoteLabel, sshDestination, type GitBranchTarget, type GitDirection, type GitRemote, type GitService } from "@notefig/git";
import type { CredentialStatus, CredentialsSurface } from "@/adapters/platform-adapter.interface";
import { platformModule } from "@/core/services";
import { gitAccountsModule } from "@/modules/git-accounts";
import { gitWorkerModule, type GitWorker } from "@/modules/git-worker";
import { path as pathutil } from "@/utils/path";

declare module "@notefig/core" {
  interface WorkspaceModules {
    gitRemote: WorkspaceGitRemote;
  }
}

export interface WorkspaceGitRemote {
  /** The repositories this branch pushes to and pulls from that take a token. Rejects with why if there are none. */
  urls(): Promise<string[]>;
  /** Rejects with what to fix. `pushed` is false if the remote has it. */
  push(): Promise<{ branch: string; pushed: boolean }>;
  /** Fast-forward; how many files changed. Rejects with what to fix. */
  pull(): Promise<number>;
  /** What a request to the HTTPS remote `url` signs in with now; null:
   *  nothing found. `url` needn't be configured yet (publishing). */
  credential(url: string): Promise<CredentialStatus | null>;
  /** Sign in to `url` with a token of this project's own, ahead of the
   *  user's account; answers with the credential now in use. */
  setToken(url: string, token: string): Promise<CredentialStatus | null>;
  /** Forget the project's own token: back to the user's account. */
  clearToken(url: string): Promise<CredentialStatus | null>;
  dispose(): void;
}

/** What to do about a failed SSH session. Nothing here is about tokens. */
export function sshProblemOf(code: string, url: string): string | undefined {
  const where = remoteLabel(url);
  const destination = sshDestination(url) ?? url;
  const problems: Record<string, string> = {
    AuthRequired: `SSH couldn't sign in to ${destination}. Add your key with ssh-add, then try again.`,
    AuthFailed: `Your SSH key can't write to ${where}.`,
    RepoNotFound: `${where} wasn't found, or your SSH key can't see it.`,
    HostUnverified: `This computer doesn't trust ${destination} yet. Run ssh -T ${destination} in a terminal and confirm its key.`,
    Network: `Couldn't reach ${where} over SSH. Check the connection and try again.`,
    UnsupportedOperation: "Notefig couldn't find the ssh command on this computer.",
  };
  return problems[code];
}

function problemOf(error: unknown, url: string): string {
  const sshProblem = error instanceof GitError && isSshRemote(url) ? sshProblemOf(error.code, url) : undefined;
  if (sshProblem) return sshProblem;
  const where = remoteLabel(url);
  const code = error instanceof GitError ? error.code : "";
  if (code === "AuthRequired") return `No credentials work for ${where}. Sign in under Settings → Git accounts.`;
  if (code === "AuthFailed") return `These credentials can't access ${where}. It needs write access to its contents.`;
  if (code === "RepoNotFound") return `${where} wasn't found, or these credentials can't see it.`;
  if (code === "Network") return `Couldn't reach ${remoteHost(url)}. Check the connection and try again.`;
  if (code === "Throttled") return "The host is rate limiting requests. Try again in a minute.";
  if (code === "NotFastForward" || code === "RefConflict") return "The remote has commits this branch doesn't. Pull them first, then push.";
  return error instanceof Error ? error.message : String(error);
}

export interface WorkspaceGitRemoteDeps {
  workspacePath: string;
  gitWorker: GitWorker;
  credentials: Pick<CredentialsSurface, "status" | "set" | "delete">;
  /** Announces that how `host`'s remotes sign in changed. */
  announce: (host: string) => void;
}

export function createWorkspaceGitRemote(deps: WorkspaceGitRemoteDeps): WorkspaceGitRemote {
  const root = pathutil.normalize(deps.workspacePath);
  const gitDir = pathutil.join(root, ".git");
  let git: GitService | null = null;
  let operation: Promise<void> = Promise.resolve();
  const service = () => (git ??= deps.gitWorker.create({ repoPath: root, gitDir }));

  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const run = operation.then(work);
    operation = run.then(() => undefined, () => undefined);
    return run;
  };

  const changing = async (url: string, work: Promise<CredentialStatus | null>) => {
    const status = await work;
    deps.announce(remoteHost(url));
    return status;
  };

  const target = async (direction: GitDirection): Promise<GitBranchTarget | { problem: string }> => {
    const found = await service().remoteTarget(direction);
    if ("url" in found && !isHttpsRemote(found.url) && !isSshRemote(found.url)) {
      return { problem: "Only HTTPS and SSH remotes are supported." };
    }
    return found;
  };

  /** Run `work` on the target, its failures said in the user's terms. */
  const onTarget = async <T>(
    direction: GitDirection,
    work: (remote: GitRemote, found: GitBranchTarget) => Promise<T>,
  ): Promise<T> => {
    const found = await target(direction);
    if ("problem" in found) throw new Error(found.problem);
    try {
      // The repository whose git config applies when finding the credential.
      return await work({ name: found.remote, url: found.url, credential: root }, found);
    } catch (error) {
      throw new Error(problemOf(error, found.url));
    }
  };

  return {
    async urls() {
      const found = await Promise.all([target("push"), target("pull")]);
      const urls = found.flatMap((each) => ("url" in each ? [each.url] : []));
      if (urls.length === 0 && "problem" in found[0]) throw new Error(found[0].problem);
      const withTokens = urls.filter((url) => !isSshRemote(url));
      if (withTokens.length === 0) throw new Error("This remote signs in with your SSH keys, so it doesn't use a token.");
      return [...new Set(withTokens)];
    },
    push: () => exclusive(() =>
      onTarget("push", async (remote, found) => ({
        branch: found.branch,
        pushed: await service().pushBranch(remote, found),
      }))),
    pull: () => exclusive(() => onTarget("pull", (remote, found) => service().pullBranch(remote, found))),
    credential: (url) => deps.credentials.status(url, root),
    setToken: (url, token) => changing(url, deps.credentials.set(url, root, token)),
    clearToken: (url) => changing(url, deps.credentials.delete(url, root)),
    dispose() {
      if (git) deps.gitWorker.dispose(gitDir);
    },
  };
}

export const gitRemoteModule = defineModule({
  name: "gitRemote",
  needs: [platformModule, gitWorkerModule, gitAccountsModule],
  workspace: {
    create: (ctx) =>
      createWorkspaceGitRemote({
        workspacePath: ctx.workspace.path,
        gitWorker: ctx.use("gitWorker"),
        credentials: ctx.use("platform").credentials,
        announce: (host) => ctx.hooks.emit("git:credentials-changed", { host }),
      }),
    dispose: (remote) => remote.dispose(),
  },
});
