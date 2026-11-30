/**
 * Sync settings for a folder with no remote yet (`setup: "unpublished"`):
 * publish it to a new, empty repository, then it syncs.
 *
 * Two steps, so nothing leaves the device unseen: the repository (created
 * on one of the user's Git accounts, or an empty one's address pasted),
 * then what would be pushed, to confirm.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isHttpsRemote, isSshRemote, remoteLabel } from "@notefig/git";
import { Input } from "@notefig/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@notefig/ui/select";
import { useCore } from "@notefig/core/react";
import { Link, SettingsButton } from "@/components/ui/quiet-controls";
import { useAction, type Runner } from "@/hooks/use-action";
import { hostLabel } from "@/modules/git-accounts";
import { useGitAccounts } from "@/modules/git-accounts/react";
import type { GitAccount } from "@/adapters/platform-adapter.interface";
import type { PublishPreview, WorkspaceSync } from "@/modules/sync";
import { getFileName } from "@/utils/fs";
import { ProjectCredential } from "./project-credential";

interface Checked {
  url: string;
  preview: PublishPreview;
}

export function PublishForm({ sync }: { sync: WorkspaceSync }) {
  const action = useAction();
  const [checked, setChecked] = useState<Checked | null>(null);
  /** Check a repository, then show what would go to it. */
  const check = (name: string, url: () => Promise<string>) =>
    action.run(name, async () => {
      const target = await url();
      setChecked({ url: target, preview: await sync.previewPublish(target) });
    });
  return (
    <div data-sync-publish="" className="space-y-2 py-2 text-sm">
      {checked ? (
        <ConfirmPublish sync={sync} checked={checked} action={action} onBack={() => setChecked(null)} />
      ) : (
        <PickRepository workspacePath={sync.workspacePath} action={action} check={check} />
      )}
      {action.error && <p className="leading-snug text-destructive">{action.error}</p>}
    </div>
  );
}

/** What publishing would send, and the go-ahead. */
function ConfirmPublish({
  sync,
  checked,
  action,
  onBack,
}: {
  sync: WorkspaceSync;
  checked: Checked;
  action: Runner;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const { files, excluded, branch, commits } = checked.preview;
  return (
    <div data-sync-publish="confirm" className="space-y-2">
      <p className="leading-snug">{t("syncPublishSummary", { count: files, repo: remoteLabel(checked.url), branch })}</p>
      {excluded.length > 0 && (
        <p className="leading-snug text-muted-foreground">{t("syncPublishLeftOut", { names: excluded.join(", ") })}</p>
      )}
      {commits > 0 && <p className="leading-snug text-muted-foreground">{t("syncPublishHistory", { count: commits })}</p>}
      <div className="flex items-center gap-1.5">
        <SettingsButton
          busy={action.busy === "publish"}
          disabled={action.busy !== null}
          onClick={() => void action.run("publish", () => sync.publish(checked.url))}
        >
          {t("syncPublish")}
        </SettingsButton>
        <Link onClick={onBack}>{t("cancel")}</Link>
      </div>
    </div>
  );
}

/** A repository to publish to: a new one on a host the user is signed in
 *  to, or an empty one's address. */
function PickRepository({
  workspacePath,
  action,
  check,
}: {
  workspacePath: string;
  action: Runner;
  check: (name: string, url: () => Promise<string>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { gitAccounts } = useCore();
  const [url, setUrl] = useState("");
  const accounts = useGitAccounts();
  const signedIn = (accounts.data ?? []).filter((account) => account.login && !account.rejected);
  const address = url.trim();
  const valid = isHttpsRemote(address) || isSshRemote(address);
  return (
    <div data-sync-publish="pick" className="space-y-2.5">
      <p className="leading-snug text-muted-foreground">{t("syncUnpublishedDescription")}</p>
      <CreateOnHost
        accounts={signedIn}
        defaultName={getFileName(workspacePath)}
        action={action}
        onCreate={(account, name) =>
          check("create", async () => {
            const created = await gitAccounts.createRepo(account.host, account.login!, name);
            // Pushed to as the account it was made under, default or not.
            if (!account.isDefault) await gitAccounts.chooseFor(created.url, account.login);
            setUrl(created.url);
            return created.url;
          })
        }
      />
      <form
        className="space-y-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) void check("preview", async () => address);
        }}
      >
        <div className="flex items-center gap-1.5">
          <Input
            aria-label={t("syncRepository")}
            autoComplete="off"
            spellCheck={false}
            className="h-8 min-w-0 flex-1 text-sm"
            placeholder={t("syncPublishUrlPlaceholder")}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
          <SettingsButton type="submit" busy={action.busy === "preview"} disabled={!valid || action.busy !== null}>
            {t("syncPublishNext")}
          </SettingsButton>
        </div>
      </form>
      {/* Outside the form: its token form submits on its own. */}
      {valid && isHttpsRemote(address) && <ProjectCredential key={address} workspacePath={workspacePath} url={address} />}
    </div>
  );
}

/** A name, the account to create it under (when there's a choice), and
 *  Create. */
function CreateOnHost({
  accounts,
  defaultName,
  action,
  onCreate,
}: {
  accounts: GitAccount[];
  defaultName: string;
  action: Runner;
  onCreate: (account: GitAccount, name: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(defaultName);
  const [chosen, setChosen] = useState<string | null>(null);
  if (accounts.length === 0) return null;
  const keyOf = (account: GitAccount) => `${account.host}/${account.login}`;
  const account = accounts.find((each) => keyOf(each) === chosen) ?? accounts[0]!;
  return (
    <div className="flex items-center gap-2">
      <Input
        aria-label={t("syncPublishName")}
        className="h-8 min-w-0 flex-1 text-sm"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      {accounts.length > 1 && (
        <Select value={keyOf(account)} onValueChange={setChosen}>
          <SelectTrigger aria-label={t("syncPublishOn")} className="h-8 w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {accounts.map((each) => (
              <SelectItem key={keyOf(each)} value={keyOf(each)}>
                {t("syncPublishAccount", { host: hostLabel(each.host), login: each.login })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <SettingsButton
        type="button"
        busy={action.busy === "create"}
        disabled={action.busy !== null || !name.trim()}
        onClick={() => onCreate(account, name.trim())}
      >
        {accounts.length > 1 ? t("syncPublishCreateHere") : t("syncPublishCreate", { host: hostLabel(account.host) })}
      </SettingsButton>
    </div>
  );
}
