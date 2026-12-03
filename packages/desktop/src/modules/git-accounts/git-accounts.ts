/**
 * `core.gitAccounts`: the user's accounts on GitHub and GitLab (Settings →
 * Git accounts), and their repositories there. A host can have several:
 * those added here with a token, then whatever the user's own tools sign
 * in with (git's credential helper, the GitHub CLI). The first is the
 * host's default, what its remotes sign in with unless one is chosen for
 * a remote (`chooseFor`). Tokens live and are used in Rust
 * (`platform.credentials`); this only ever sees who each account is.
 *
 * Any change to how a remote signs in, here or a project's own token
 * (`gitRemote`), is announced as `"git:credentials-changed"`, and counted
 * in `version()`, so what was read with the old credential is read again.
 */
import { defineModule } from "@notefig/core";
import { remoteHost } from "@notefig/git";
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

/** How each covered host's own CLI signs in, which Notefig then reads. */
export const HOST_CLI_LOGIN: Record<string, string> = { "github.com": "gh auth login", "gitlab.com": "glab auth login" };

export interface GitAccounts {
  /** The platform keeps credentials (desktop). Elsewhere nothing shows. */
  readonly supported: boolean;
  /** Every account on each covered host, each host's default first. */
  list(): Promise<GitAccount[]>;
  /** Look again, for a sign-in made outside Notefig (`gh` or `glab auth login`,
   *  git's helper): every remote's credential is looked up afresh. */
  refresh(): Promise<GitAccount[]>;
  /** Add an account on `host` with a token, once the host accepts it.
   *  Rejects with why not. */
  add(host: string, token: string): Promise<GitAccount[]>;
  /** Remove an account added on `host`. */
  remove(host: string, login: string): Promise<GitAccount[]>;
  /** Make an added account its host's default. */
  makeDefault(host: string, login: string): Promise<GitAccount[]>;
  /** The account chosen for the remote `url`; null: the host's default. */
  chosenFor(url: string): Promise<string | null>;
  /** Sign in to the remote `url` as `login`, or (null) the default. */
  chooseFor(url: string, login: string | null): Promise<void>;
  /** The repositories across the user's accounts, by host. */
  repos(): Promise<HostListing[]>;
  /** A new, empty private repository on `host`, under `login`. Rejects
   *  with what to do. */
  createRepo(host: string, login: string, name: string): Promise<HostRepo>;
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
    | "supported"
    | "accounts"
    | "refreshAccounts"
    | "addAccount"
    | "removeAccount"
    | "setDefaultAccount"
    | "remoteAccount"
    | "setRemoteAccount"
    | "hostRepos"
    | "createHostRepo"
  >;
  /** Announces a change; the module's own sign in and out go through it. */
  announce: (host: string) => void;
}

export function createGitAccounts({ credentials, announce }: GitAccountsDeps): GitAccounts {
  let version = 0;
  const listeners = new Set<() => void>();
  const after = async <T>(host: string, work: Promise<T>) => {
    const result = await work;
    announce(host);
    return result;
  };
  return {
    get supported() {
      return credentials.supported;
    },
    list: () => credentials.accounts(),
    async refresh() {
      const accounts = await credentials.refreshAccounts();
      for (const host of Object.keys(ACCOUNT_HOSTS)) announce(host);
      return accounts;
    },
    add: (host, token) => after(host, credentials.addAccount(host, token)),
    remove: (host, login) => after(host, credentials.removeAccount(host, login)),
    makeDefault: (host, login) => after(host, credentials.setDefaultAccount(host, login)),
    chosenFor: (url) => credentials.remoteAccount(url),
    chooseFor: (url, login) => after(remoteHost(url), credentials.setRemoteAccount(url, login)),
    repos: () => credentials.hostRepos(),
    createRepo: (host, login, name) => credentials.createHostRepo(host, login, name),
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
