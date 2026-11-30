/**
 * The Remote tool for a folder with no remote yet (`setup: "unpublished"`):
 * publish it to a new, empty repository, then it syncs.
 *
 * Two steps, so nothing leaves the device unseen: the repository (created
 * on the user's GitHub or GitLab account when they're signed in there, or
 * an empty one's address pasted), then what would be pushed, to confirm.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { isHttpsRemote, isSshRemote, remoteLabel } from "@notefig/git";
import { Input } from "@notefig/ui/input";
import { useCore } from "@notefig/core/react";
import type { PublishPreview, WorkspaceSync } from "@/modules/sync";
import { getFileName } from "@/utils/fs";
import { Link, Small, useAction, type Runner } from "./controls";
import { RemoteCredential } from "./credential";

const HOST_LABELS: Record<string, string> = { "github.com": "GitHub", "gitlab.com": "GitLab" };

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
    <div className="space-y-2">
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
  const { files, excluded, branch } = checked.preview;
  return (
    <div data-sync-publish="confirm" className="space-y-2">
      <p className="leading-snug">{t("syncPublishSummary", { count: files, repo: remoteLabel(checked.url), branch })}</p>
      {excluded.length > 0 && (
        <p className="leading-snug text-muted-foreground">{t("syncPublishLeftOut", { names: excluded.join(", ") })}</p>
      )}
      <div className="flex items-center gap-1.5">
        <Small
          busy={action.busy === "publish"}
          disabled={action.busy !== null}
          onClick={() => void action.run("publish", () => sync.publish(checked.url))}
        >
          {t("syncPublish")}
        </Small>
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
  const { platform } = useCore();
  const [url, setUrl] = useState("");
  const hosts = useQuery({ queryKey: ["host-repos"], queryFn: () => platform.credentials.hostRepos(), staleTime: 60_000 });
  const address = url.trim();
  const valid = isHttpsRemote(address) || isSshRemote(address);
  return (
    <div data-sync-publish="pick" className="space-y-2.5">
      <p className="leading-snug text-muted-foreground">{t("syncUnpublishedDescription")}</p>
      <CreateOnHost
        hosts={(hosts.data ?? []).map((listing) => listing.host)}
        defaultName={getFileName(workspacePath)}
        action={action}
        onCreate={(host, name) =>
          check(`create ${host}`, async () => {
            const created = await platform.credentials.createHostRepo(host, name);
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
            className="h-6 min-w-0 flex-1 px-2 text-xs"
            placeholder={t("syncPublishUrlPlaceholder")}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
          <Small type="submit" busy={action.busy === "preview"} disabled={!valid || action.busy !== null}>
            {t("syncPublishNext")}
          </Small>
        </div>
        {valid && isHttpsRemote(address) && (
          <div className="text-muted-foreground">
            <RemoteCredential key={address} url={address} repo={workspacePath} />
          </div>
        )}
      </form>
    </div>
  );
}

/** A name, and one button per host the user is signed in to. */
function CreateOnHost({
  hosts,
  defaultName,
  action,
  onCreate,
}: {
  hosts: string[];
  defaultName: string;
  action: Runner;
  onCreate: (host: string, name: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(defaultName);
  if (hosts.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <Input
        aria-label={t("syncPublishName")}
        className="h-6 px-2 text-xs"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        {hosts.map((host) => (
          <Small
            key={host}
            type="button"
            busy={action.busy === `create ${host}`}
            disabled={action.busy !== null || !name.trim()}
            onClick={() => onCreate(host, name.trim())}
          >
            {t("syncPublishCreate", { host: HOST_LABELS[host] ?? host })}
          </Small>
        ))}
      </div>
    </div>
  );
}
