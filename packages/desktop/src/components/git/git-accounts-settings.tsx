/**
 * Settings → Git accounts: who Notefig signs in to GitHub and GitLab as.
 * Laid out like Tower's and VS Code's account lists: one group per host,
 * its accounts in a bordered list, the default first and marked, each
 * with where its token comes from and, for one added here, a menu to make
 * it the default or remove it. "Add account" opens a token field under
 * the host. Accounts the user's own tools sign in with (git's credential
 * helper, `gh` for GitHub, `glab` for GitLab) show too; "Check again" after signing in there.
 *
 * A project's remote can pick another account than the default, in its
 * Sync settings.
 */
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Github, Gitlab, KeyRound, MoreHorizontal, Plus, RefreshCw } from "lucide-react";
import { Button } from "@notefig/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@notefig/ui/dropdown-menu";
import { cn } from "@notefig/ui/utils";
import { useCore } from "@notefig/core/react";
import type { GitAccount } from "@/adapters/platform-adapter.interface";
import { ACCOUNT_HOSTS, HOST_CLI_LOGIN, hostLabel, tokenHelp } from "@/modules/git-accounts";
import { useGitAccounts } from "@/modules/git-accounts/react";
import { useAction, type Runner } from "@/hooks/use-action";
import { SettingsSectionActions } from "@/components/editor/settings-section";
import { TokenForm } from "./token-form";

const HOST_ICONS: Record<string, typeof Github> = { "github.com": Github, "gitlab.com": Gitlab };

export function GitAccountsSettings() {
  const { t } = useTranslation();
  const { gitAccounts } = useCore();
  const accounts = useGitAccounts();
  const checking = useAction();
  if (!gitAccounts.supported) {
    return <p className="text-sm text-muted-foreground">{t("syncUnsupported")}</p>;
  }
  return (
    <div data-git-accounts="" className="space-y-5">
      <SettingsSectionActions>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground"
          title={t("gitAccountsRefresh")}
          aria-label={t("gitAccountsRefresh")}
          disabled={accounts.isFetching || checking.busy !== null}
          onClick={() => void checking.run("check", () => gitAccounts.refresh())}
        >
          <RefreshCw className={cn("h-4 w-4", (accounts.isFetching || checking.busy !== null) && "animate-spin")} />
        </Button>
      </SettingsSectionActions>
      <p className="text-sm text-muted-foreground">{t("gitAccountsDescription")}</p>
      {Object.keys(ACCOUNT_HOSTS).map((host) => (
        <HostAccounts
          key={host}
          host={host}
          accounts={(accounts.data ?? []).filter((account) => account.host === host)}
          pending={accounts.isPending}
        />
      ))}
      <p className="text-xs text-muted-foreground">{t("gitAccountsOtherHosts")}</p>
    </div>
  );
}

/** One host: its accounts, and adding one. */
function HostAccounts({ host, accounts, pending }: { host: string; accounts: GitAccount[]; pending: boolean }) {
  const { t } = useTranslation();
  const { gitAccounts } = useCore();
  const [adding, setAdding] = useState(false);
  const action = useAction();
  const Icon = HOST_ICONS[host] ?? KeyRound;
  const add = (token: string) =>
    action.run("add", async () => {
      await gitAccounts.add(host, token);
      setAdding(false);
    });
  return (
    <section data-git-host={host} className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Icon className="h-4 w-4" />
          {hostLabel(host)}
        </h3>
        {!adding && (
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setAdding(true)}>
            <Plus />
            {t("gitAccountAdd")}
          </Button>
        )}
      </div>
      {accounts.length > 0 ? (
        <ul className="divide-y divide-border rounded-md border border-border">
          {accounts.map((account) => (
            <AccountRow key={`${account.source} ${account.login}`} account={account} action={action} />
          ))}
        </ul>
      ) : (
        !pending && (
          <p className="rounded-md border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground">
            <Trans
              i18nKey="gitAccountNone"
              values={{ command: HOST_CLI_LOGIN[host] }}
              components={{ code: <code className="rounded bg-muted px-1 font-mono text-xs text-foreground" /> }}
            />
          </p>
        )
      )}
      {adding && (
        <div className="space-y-1.5 rounded-md bg-muted/40 p-3">
          <p className="text-sm text-muted-foreground">{t("gitAccountAddHint", { host: hostLabel(host) })}</p>
          <TokenForm
            help={tokenHelp(host)}
            busy={action.busy === "add"}
            onSave={add}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
      {action.error && <p className="text-sm text-destructive">{action.error}</p>}
    </section>
  );
}

function describe(account: GitAccount, t: TFunction): string {
  if (account.rejected) return t("gitAccountRejected", { host: hostLabel(account.host) });
  return t(`gitAccountFrom-${account.source}`);
}

function AccountRow({ account, action }: { account: GitAccount; action: Runner }) {
  const { t } = useTranslation();
  const { gitAccounts } = useCore();
  const login = account.login ?? t("gitAccountUnknownLogin");
  const added = account.source === "account" && account.login !== null;
  return (
    <li data-git-account={login} className="flex items-center gap-3 px-3 py-2.5">
      <span
        aria-hidden
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium uppercase"
      >
        {login.slice(0, 1)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm">
          <span className="truncate font-medium">{login}</span>
          {account.isDefault && (
            <span className="rounded border border-border px-1.5 text-xs text-muted-foreground">{t("gitAccountDefault")}</span>
          )}
        </div>
        <p className={cn("truncate text-xs", account.rejected ? "text-destructive" : "text-muted-foreground")}>
          {describe(account, t)}
        </p>
      </div>
      {added && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground"
              aria-label={t("gitAccountMenu", { login })}
              disabled={action.busy !== null}
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!account.isDefault && (
              <DropdownMenuItem
                onSelect={() => void action.run("default", () => gitAccounts.makeDefault(account.host, account.login!))}
              >
                {t("gitAccountMakeDefault")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => void action.run("remove", () => gitAccounts.remove(account.host, account.login!))}
            >
              {t("gitAccountRemove")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
