/**
 * How an HTTPS remote signs in: the credential in use (a pasted token,
 * git's own, the GitHub CLI), and pasting a token for it. The secret is
 * only ever sent to Rust (`platform.credentials`), never read back.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Input } from "@notefig/ui/input";
import { useCore } from "@notefig/core/react";
import type { CredentialStatus } from "@/adapters/platform-adapter.interface";
import { Link, Small, useAction } from "./controls";

/** Where to create a token with only what sync needs. */
function tokenHelp(url: string): string | null {
  const { host, pathname } = new URL(url);
  if (host === "github.com") {
    const owner = pathname.split("/")[1] ?? "";
    return `https://github.com/settings/personal-access-tokens/new?name=Notefig+sync&target_name=${owner}&contents=write`;
  }
  if (host.includes("gitlab")) {
    return `https://${host}/-/user_settings/personal_access_tokens?name=Notefig+sync&scopes=read_repository,write_repository`;
  }
  return null;
}

/**
 * An HTTPS remote's credential, and switching it. `repo` is the
 * repository whose git config applies when finding it (for a clone, the
 * folder it goes into). `onChanged` runs after each switch.
 */
export function RemoteCredential({
  url,
  repo,
  onChanged,
}: {
  url: string;
  repo: string;
  onChanged?: (status: CredentialStatus | null) => void;
}) {
  const { t } = useTranslation();
  const { platform } = useCore();
  const queryClient = useQueryClient();
  const queryKey = ["sync-credential", repo, url];
  const credential = useQuery({
    queryKey,
    queryFn: () => platform.credentials.status(url, repo),
    staleTime: Infinity,
  });
  const [pasting, setPasting] = useState(false);
  const action = useAction();

  /** Replace the status in place. */
  const change = (name: string, work: () => Promise<CredentialStatus | null>) =>
    action.run(name, async () => {
      const status = await work();
      queryClient.setQueryData(queryKey, status);
      setPasting(false);
      onChanged?.(status);
    });

  if (credential.isPending)
    return (
      <span className="text-muted-foreground">
        {t("syncLookingForCredentials")}
      </span>
    );
  const status = credential.data ?? null;
  return (
    <div className="space-y-1.5">
      <div>
        {status
          ? t(`syncCredential-${status.source}`, { username: status.username })
          : t("syncNoCredentials")}
      </div>
      {status && !pasting && (
        <Link
          onClick={() =>
            status.source === "stored"
              ? void change("switch", () =>
                  platform.credentials.delete(url, repo),
                )
              : setPasting(true)
          }
        >
          {t(
            status.source === "stored"
              ? "syncUseGitCredentials"
              : "syncUseToken",
          )}
        </Link>
      )}
      {(pasting || !status) && (
        <TokenForm
          url={url}
          busy={action.busy === "save"}
          onCancel={status ? () => setPasting(false) : undefined}
          onSave={(token) =>
            change("save", () => platform.credentials.set(url, repo, token))
          }
        />
      )}
      {action.error && <p className="text-destructive">{action.error}</p>}
    </div>
  );
}

export function TokenForm({
  url,
  busy,
  onSave,
  onCancel,
}: {
  url: string;
  busy: boolean;
  onSave: (token: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const { platform } = useCore();
  const [token, setToken] = useState("");
  const help = tokenHelp(url);
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(token).then(() => setToken(""));
      }}
    >
      <div className="flex items-center gap-1.5">
        <Input
          type="password"
          autoComplete="off"
          className="h-6 min-w-0 flex-1 px-2 text-xs"
          placeholder={t("syncTokenPlaceholder")}
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
        <Small type="submit" busy={busy} disabled={!token.trim() || busy}>
          {t("syncSaveToken")}
        </Small>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {help && (
          <Link onClick={() => void platform.ui.openExternal(help)}>
            {t("syncCreateToken")}
          </Link>
        )}
        {onCancel && <Link onClick={onCancel}>{t("cancel")}</Link>}
      </div>
    </form>
  );
}
