/**
 * How a project's remote signs in, as a Sync settings row: the account in
 * use (Settings → Git accounts, or the user's own tools), and, as the
 * exception, a token of the project's own for this one remote. An SSH
 * remote signs in with the user's keys. The secret only ever goes to Rust.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@notefig/ui/button";
import { isSshRemote, remoteHost, remoteLabel } from "@notefig/git";
import type { CredentialStatus } from "@/adapters/platform-adapter.interface";
import { SettingRow } from "@/components/editor/settings-section";
import { TokenForm } from "@/components/git/token-form";
import { Link } from "@/components/ui/quiet-controls";
import { useAction } from "@/hooks/use-action";
import { useOpenSettingsSection } from "@/hooks/use-open-settings-section";
import { GIT_ACCOUNTS_SECTION } from "@/components/git/sections";
import { hostLabel, tokenHelp } from "@/modules/git-accounts";
import { useRemoteCredential } from "@/modules/git-remote/react";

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
  /** Runs after the project's token is set or cleared. */
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  if (isSshRemote(url)) return <SettingRow title={t("syncSignIn")} description={t("syncCredential-ssh")} />;
  return <HttpsCredential workspacePath={workspacePath} url={url} onChanged={onChanged} />;
}

function HttpsCredential({ workspacePath, url, onChanged }: { workspacePath: string; url: string; onChanged?: () => void }) {
  const { t } = useTranslation();
  const { status, gitRemote } = useRemoteCredential(workspacePath, url);
  const openSection = useOpenSettingsSection();
  const [pasting, setPasting] = useState(false);
  const action = useAction();
  const change = (name: string, work: () => Promise<unknown>) =>
    action.run(name, async () => {
      await work();
      setPasting(false);
      onChanged?.();
    });
  const current = status.data ?? null;
  const own = current?.source === "stored";
  const owner = remoteLabel(url).split("/")[1];
  return (
    <div data-sync-credential={current?.source ?? "none"}>
      <SettingRow
        title={t("syncSignIn")}
        description={status.isPending ? t("syncLookingForCredentials") : describe(current, url, t)}
      >
        {!own && !pasting && (
          <Button variant="outline" size="sm" onClick={() => openSection(GIT_ACCOUNTS_SECTION)}>
            {t("gitAccounts")}
          </Button>
        )}
      </SettingRow>
      <div className="space-y-2 pb-2 text-sm">
        {pasting ? (
          <TokenForm
            help={tokenHelp(remoteHost(url), owner)}
            busy={action.busy === "save"}
            onSave={(token) => change("save", () => gitRemote!.setToken(url, token))}
            onCancel={() => setPasting(false)}
          />
        ) : (
          <Link onClick={() => (own ? void change("clear", () => gitRemote!.clearToken(url)) : setPasting(true))}>
            {t(own ? "syncUseAccount" : "syncUseProjectToken")}
          </Link>
        )}
        {action.error && <p className="text-destructive">{action.error}</p>}
      </div>
    </div>
  );
}
