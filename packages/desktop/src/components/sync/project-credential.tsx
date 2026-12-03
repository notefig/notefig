/**
 * Which account a project's remote signs in with, as a settings row: the
 * host's default (Settings → Git accounts), or another of the user's
 * accounts there, picked for this remote alone. Under it, what requests
 * sign in with now.
 *
 * A host Git accounts doesn't cover (a self-hosted server) signs in with
 * git's credential helper, or a token saved for the repository. A token
 * saved that way on a covered host, from before accounts, shows with a
 * way to drop it. An SSH remote signs in with the user's keys.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@notefig/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@notefig/ui/select";
import { useCore } from "@notefig/core/react";
import { isSshRemote, remoteHost, remoteLabel } from "@notefig/git";
import type { CredentialStatus, GitAccount } from "@/adapters/platform-adapter.interface";
import { SettingRow } from "@/components/editor/settings-section";
import { TokenForm } from "@/components/git/token-form";
import { GIT_ACCOUNTS_SECTION } from "@/components/editor/settings-section-ids";
import { Link } from "@/components/ui/quiet-controls";
import { useAction, type Runner } from "@/hooks/use-action";
import { useOpenSettingsSection } from "@/hooks/use-open-settings-section";
import { ACCOUNT_HOSTS, hostLabel, tokenHelp } from "@/modules/git-accounts";
import { useChosenAccount, useHostAccounts } from "@/modules/git-accounts/react";
import { useRemoteCredential } from "@/modules/git-remote/react";

const DEFAULT = "default";
const ADD = "add";

function describe(status: CredentialStatus | null, url: string, t: TFunction): string {
  const host = hostLabel(remoteHost(url));
  if (!status) return t("syncNoCredentials", { host });
  return t(`syncCredential-${status.source}`, { username: status.username, host });
}

export function ProjectCredential({
  workspacePath,
  url,
  onChanged,
}: {
  workspacePath: string;
  url: string;
  /** Runs after the account or token is changed. */
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  if (isSshRemote(url)) return <SettingRow title={t("syncSignIn")} description={t("syncCredential-ssh")} />;
  return <HttpsCredential workspacePath={workspacePath} url={url} onChanged={onChanged} />;
}

/** How the remote's sign-in can be changed here: an account to pick,
 *  a token saved for the repository to drop, or one to save (a host
 *  accounts don't cover). */
type Mode = "account" | "saved" | "token";

function modeOf(status: CredentialStatus | null, url: string): Mode {
  if (status?.source === "stored") return "saved";
  return remoteHost(url) in ACCOUNT_HOSTS ? "account" : "token";
}

/** What requests sign in with, under the row; nothing when the account
 *  picker already names the added account in use. */
function useSignInLine(url: string, current: CredentialStatus | null, pending: boolean): string | undefined {
  const { t } = useTranslation();
  const listed = (useHostAccounts(remoteHost(url)).data ?? []).some((account) => account.login && !account.rejected);
  if (pending) return t("syncLookingForCredentials");
  if (listed && current?.source === "account" && modeOf(current, url) === "account") return undefined;
  return describe(current, url, t);
}

function HttpsCredential({ workspacePath, url, onChanged }: { workspacePath: string; url: string; onChanged?: () => void }) {
  const { t } = useTranslation();
  const { status, gitRemote } = useRemoteCredential(workspacePath, url);
  const action = useAction();
  const change = (name: string, work: () => Promise<unknown>) =>
    action.run(name, async () => {
      await work();
      onChanged?.();
    });
  const current = status.data ?? null;
  const mode = modeOf(current, url);
  const covered = remoteHost(url) in ACCOUNT_HOSTS;
  const description = useSignInLine(url, current, status.isPending);
  return (
    <div data-sync-credential={current?.source ?? "none"}>
      <SettingRow title={t(covered ? "syncAccount" : "syncSignIn")} description={description}>
        {mode === "account" && <AccountPicker url={url} action={action} change={change} />}
      </SettingRow>
      <div className="space-y-2 pb-2 text-sm">
        {mode === "saved" && (
          <Link onClick={() => void change("clear", () => gitRemote!.clearToken(url))}>
            {t(covered ? "syncUseAccount" : "syncForgetToken")}
          </Link>
        )}
        {mode === "token" && (
          <RepositoryToken url={url} busy={action.busy === "save"} onSave={(token) => change("save", () => gitRemote!.setToken(url, token))} />
        )}
        {action.error && <p className="text-destructive">{action.error}</p>}
      </div>
    </div>
  );
}

function accountLabel(account: GitAccount, t: TFunction): string {
  return account.login ?? t("gitAccountUnknownLogin");
}

/** The host's default, or one of its other accounts; "Add account…"
 *  goes to Git accounts. */
function AccountPicker({
  url,
  action,
  change,
}: {
  url: string;
  action: Runner;
  change: (name: string, work: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { gitAccounts } = useCore();
  const host = remoteHost(url);
  const accounts = (useHostAccounts(host).data ?? []).filter((account) => account.login && !account.rejected);
  const chosen = useChosenAccount(url).data ?? null;
  const openSection = useOpenSettingsSection();
  const fallback = accounts.find((account) => account.isDefault);
  if (accounts.length === 0) {
    return (
      <Button variant="outline" size="sm" onClick={() => openSection(GIT_ACCOUNTS_SECTION)}>
        {t("gitAccounts")}
      </Button>
    );
  }
  // The default, chosen by name or not, shows as "Default (login)".
  const value = chosen && chosen !== fallback?.login && accounts.some((account) => account.login === chosen) ? chosen : DEFAULT;
  return (
    <Select
      value={value}
      disabled={action.busy !== null}
      onValueChange={(next) => {
        if (next === ADD) return openSection(GIT_ACCOUNTS_SECTION);
        void change("choose", () => gitAccounts.chooseFor(url, next === DEFAULT ? null : next));
      }}
    >
      <SelectTrigger aria-label={t("syncAccount")} className="h-8 w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value={DEFAULT}>
          {t("syncAccountDefault", { login: fallback ? accountLabel(fallback, t) : remoteLabel(url) })}
        </SelectItem>
        {accounts.filter((account) => account !== fallback).map((account) => (
          <SelectItem key={account.login} value={account.login!}>
            {accountLabel(account, t)}
          </SelectItem>
        ))}
        <SelectSeparator />
        <SelectItem value={ADD}>{t("gitAccountAddEllipsis")}</SelectItem>
      </SelectContent>
    </Select>
  );
}

/** A token for a remote on a host Git accounts doesn't cover. */
function RepositoryToken({ url, busy, onSave }: { url: string; busy: boolean; onSave: (token: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [pasting, setPasting] = useState(false);
  if (!pasting) return <Link onClick={() => setPasting(true)}>{t("syncUseRepositoryToken")}</Link>;
  return (
    <TokenForm
      help={tokenHelp(remoteHost(url))}
      busy={busy}
      onSave={async (token) => {
        await onSave(token);
        setPasting(false);
      }}
      onCancel={() => setPasting(false)}
    />
  );
}
