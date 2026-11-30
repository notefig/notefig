/**
 * `core.gitAccounts`: the user's accounts on GitHub and GitLab (Settings →
 * Git accounts), and their repositories there. An account is what every
 * remote on its host signs in with, unless a project has its own token:
 * a token pasted here, else whatever the user's own tools sign in with
 * (git's credential helper, the GitHub CLI). Tokens live and are used in
 * Rust (`platform.credentials`); this only ever sees who the account is.
 *
 * Any change to how a remote signs in, here or a project's own token
 * (`gitRemote`), is announced as `"git:credentials-changed"`, and counted
 * in `version()`, so what was read with the old credential is read again.
 */
import { defineModule } from "@notefig/core";
import type { CredentialsSurface, GitAccount, HostListing, HostRepo } from "@/adapters/platform-adapter.interface";
import { platformModule } from "@/core/services";

declare module "@notefig/core" {
  interface CoreModules {
    gitAccounts: GitAccounts;
  }
  interface CoreHookMap {
    /** How a remote on `host` signs in changed: an account signed in or
     *  out, or a project's own token set or cleared. */
    "git:credentials-changed": { host: string };
  }
}

/** The hosts Git accounts covers, as the user knows them. */
export const ACCOUNT_HOSTS: Record<string, string> = { "github.com": "GitHub", "gitlab.com": "GitLab" };

export const hostLabel = (host: string) => ACCOUNT_HOSTS[host] ?? host;

export interface GitAccounts {
  /** The platform keeps credentials (desktop). Elsewhere nothing shows. */
  readonly supported: boolean;
  /** Every covered host's account, signed in or not. */
  list(): Promise<GitAccount[]>;
  /** Sign in to `host` with a token, once the host accepts it. Rejects
   *  with why not. */
  signIn(host: string, token: string): Promise<GitAccount>;
  /** Forget the token pasted for `host`: back to the user's own tools. */
  signOut(host: string): Promise<GitAccount>;
  /** The repositories on each host the user is signed in to. */
  repos(): Promise<HostListing[]>;
  /** A new, empty private repository on `host`. Rejects with what to do. */
  createRepo(host: string, name: string): Promise<HostRepo>;
  /** Counts credential changes, so a read can be keyed on it. */
  version(): number;
  subscribe(listener: () => void): () => void;
  /** Count a change: called by the module's boot for each
   *  `"git:credentials-changed"`, whoever announced it. */
  changed(): void;
}

/** Where a token for `host` is made, with only what sync needs. */
export function tokenHelp(host: string, owner = ""): string | null {
  if (host === "github.com") {
    return `https://github.com/settings/personal-access-tokens/new?name=Notefig&target_name=${owner}&contents=write`;
  }
  if (host.includes("gitlab")) {
    return `https://${host}/-/user_settings/personal_access_tokens?name=Notefig&scopes=api,read_repository,write_repository`;
  }
  return null;
}

export interface GitAccountsDeps {
  credentials: Pick<
    CredentialsSurface,
    "supported" | "accounts" | "setAccount" | "deleteAccount" | "hostRepos" | "createHostRepo"
  >;
  /** Announces a change; the module's own sign in and out go through it. */
  announce: (host: string) => void;
}

export function createGitAccounts({ credentials, announce }: GitAccountsDeps): GitAccounts {
  let version = 0;
  const listeners = new Set<() => void>();
  const after = async (host: string, work: Promise<GitAccount>) => {
    const account = await work;
    announce(host);
    return account;
  };
  return {
    get supported() {
      return credentials.supported;
    },
    list: () => credentials.accounts(),
    signIn: (host, token) => after(host, credentials.setAccount(host, token)),
    signOut: (host) => after(host, credentials.deleteAccount(host)),
    repos: () => credentials.hostRepos(),
    createRepo: (host, name) => credentials.createHostRepo(host, name),
    version: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    changed() {
      version += 1;
      for (const listener of [...listeners]) listener();
    },
  };
}

export const gitAccountsModule = defineModule({
  name: "gitAccounts",
  needs: [platformModule],
  register: (ctx) =>
    createGitAccounts({
      credentials: ctx.use("platform").credentials,
      announce: (host) => ctx.hooks.emit("git:credentials-changed", { host }),
    }),
  boot: (accounts, ctx) => ctx.hooks.on("git:credentials-changed", () => accounts.changed()),
});
