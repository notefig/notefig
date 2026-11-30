/**
 * Settings → Git accounts: how Notefig signs in to GitHub and GitLab, for
 * every project there. Laid out like GitHub Desktop's Accounts pane: one
 * row per host, who you are there and through what, and one button: add a
 * token, or remove the one you added. Signing in through your own tools
 * (git's credential helper, `gh auth login`) shows here too; refresh after.
 *
 * A project can still sign in with its own token, in its Sync settings.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Github, Gitlab, KeyRound, RefreshCw } from "lucide-react";
import { Button } from "@notefig/ui/button";
import { cn } from "@notefig/ui/utils";
import { useCore } from "@notefig/core/react";
import type { GitAccount } from "@/adapters/platform-adapter.interface";
import { hostLabel, tokenHelp } from "@/modules/git-accounts";
import { useGitAccounts } from "@/modules/git-accounts/react";
import { useAction } from "@/hooks/use-action";
import { SettingsSectionActions } from "@/components/editor/settings-section";
import { TokenForm } from "./token-form";

const HOST_ICONS: Record<string, typeof Github> = { "github.com": Github, "gitlab.com": Gitlab };

export function GitAccountsSettings() {
  const { t } = useTranslation();
  const { gitAccounts } = useCore();
  const accounts = useGitAccounts();
  if (!gitAccounts.supported) {
    return <p className="text-sm text-muted-foreground">{t("syncUnsupported")}</p>;
  }
  return (
    <div data-git-accounts="" className="space-y-1">
      <SettingsSectionActions>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground"
          title={t("gitAccountsRefresh")}
          aria-label={t("gitAccountsRefresh")}
          disabled={accounts.isFetching}
          onClick={() => void accounts.refetch()}
        >
          <RefreshCw className={cn("h-4 w-4", accounts.isFetching && "animate-spin")} />
        </Button>
      </SettingsSectionActions>
      <p className="text-sm text-muted-foreground">{t("gitAccountsDescription")}</p>
      <div className="divide-y divide-border">
        {(accounts.data ?? []).map((account) => (
          <AccountRow key={account.host} account={account} />
        ))}
        {accounts.isPending && <p className="py-3 text-sm text-muted-foreground">{t("syncLookingForCredentials")}</p>}
      </div>
      <p className="pt-1 text-xs text-muted-foreground">{t("gitAccountsOtherHosts")}</p>
    </div>
  );
}

function describe(account: GitAccount, t: TFunction): string {
  const host = hostLabel(account.host);
  if (!account.source) return t("gitAccountNone", { host });
  if (account.rejected) return t("gitAccountRejected", { host });
  return t(`gitAccount-${account.source}`, { login: account.login ?? t("gitAccountUnknownLogin") });
}

function AccountRow({ account }: { account: GitAccount }) {
  const { t } = useTranslation();
  const { gitAccounts } = useCore();
  const [pasting, setPasting] = useState(false);
  const action = useAction();
  const Icon = HOST_ICONS[account.host] ?? KeyRound;
  const added = account.source === "account";
  const signIn = (token: string) =>
    action.run("save", async () => {
      await gitAccounts.signIn(account.host, token);
      setPasting(false);
    });
  return (
    <div data-git-account={account.host} className="flex items-start gap-3 py-3">
      <Icon className="mt-0.5 h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-2">
        <div>
          <h3 className="text-sm font-medium">{hostLabel(account.host)}</h3>
          <p className={cn("text-sm", account.rejected ? "text-destructive" : "text-muted-foreground")}>
            {describe(account, t)}
          </p>
        </div>
        {pasting && (
          <TokenForm
            help={tokenHelp(account.host)}
            busy={action.busy === "save"}
            onSave={signIn}
            onCancel={() => setPasting(false)}
          />
        )}
        {action.error && <p className="text-sm text-destructive">{action.error}</p>}
      </div>
      {!pasting && (
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={action.busy !== null}
          onClick={() =>
            added ? void action.run("remove", () => gitAccounts.signOut(account.host)) : setPasting(true)
          }
        >
          {t(added ? "gitAccountRemoveToken" : account.source ? "gitAccountUseToken" : "gitAccountAddToken")}
        </Button>
      )}
    </div>
  );
}
