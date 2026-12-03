/**
 * "Open from remote", mounted once in App and opened from the add-workspace
 * menu or the command palette (`core.remoteClone.open()`).
 *
 * One form: the repository (a pasted address, or one of the user's own,
 * filtered as they type), its branch, and the folder it goes into
 * (`<Documents>/Notefig/<repo>` unless they pick another parent). It signs
 * in as the user's Git accounts do, and asks nothing about it: a remote
 * that needs a sign-in says so, with the way to Git accounts. Opening
 * clones it with progress in place, then enters the project, and syncs it
 * on this device if the project syncs.
 */
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { GitBranch, Lock } from "lucide-react";
import { remoteLabel, type GitCloneProgress } from "@notefig/git";
import { Button } from "@notefig/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@notefig/ui/dialog";
import { Input } from "@notefig/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@notefig/ui/select";
import { cn } from "@notefig/ui/utils";
import { useCore } from "@notefig/core/react";
import type { HostRepo } from "@/adapters/platform-adapter.interface";
import { GIT_ACCOUNTS_SECTION } from "@/components/editor/settings-section-ids";
import { Link } from "@/components/ui/quiet-controls";
import { useOpenSettingsSection } from "@/hooks/use-open-settings-section";
import { SHALLOW_ABOVE_KB, SignInNeeded, type CloneJob } from "@/modules/remote-clone";
import {
  isRemoteUrl,
  useCloneTarget,
  useDebounced,
  useOpenFromRemoteOpen,
  useRepoAccounts,
  useRepoMatches,
  useStartClone,
  type CloneTarget,
} from "@/modules/remote-clone/react";

/** A typed address is read once typing pauses. */
const TYPING_PAUSE_MS = 400;
const COMPACT_BUTTON = "h-7 px-2.5 text-xs";

/** Nothing where cloning isn't possible (the web). */
export function OpenFromRemoteDialog() {
  const { remoteClone } = useCore();
  const open = useOpenFromRemoteOpen();
  if (!remoteClone.available) return null;
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? remoteClone.open() : remoteClone.close())}>
      <DialogContent className="gap-3 p-5 sm:max-w-[32rem]">
        {/* Mounted only while open: each opening starts from an empty form. */}
        {open && <OpenFromRemoteForm />}
      </DialogContent>
    </Dialog>
  );
}

function OpenFromRemoteForm() {
  const { t } = useTranslation();
  const { remoteClone } = useCore();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<HostRepo | null>(null);
  const typed = useDebounced(text.trim(), TYPING_PAUSE_MS);
  // A repository picked from the list needs no pause.
  const url = picked?.url ?? (isRemoteUrl(typed) ? typed : null);
  const target = useCloneTarget(url);
  const { job, error, start } = useStartClone();
  const repoAccounts = useRepoAccounts();

  if (job) return <Cloning label={remoteLabel(url ?? "")} job={job} onCancel={() => remoteClone.close()} />;

  const submit = () => {
    if (!url || !target.dest || !target.chosen || !target.ready) return;
    void start({ url, branch: target.chosen, dest: target.dest, shallow: (picked?.sizeKb ?? 0) > SHALLOW_ABOVE_KB });
  };

  return (
    <form
      className="space-y-3 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle className="text-base">{t("openFromRemote")}</DialogTitle>
        <DialogDescription className="text-xs">{t("openFromRemoteDescription")}</DialogDescription>
      </DialogHeader>
      <RepositoryField
        text={text}
        picked={picked}
        onText={(next) => {
          setText(next);
          setPicked(null);
        }}
        several={repoAccounts.several}
        onPick={(repo) => {
          setPicked(repo);
          setText(repo.url);
          repoAccounts.signInAs(repo);
        }}
      />
      {url && <TargetFields target={target} />}
      {error && <p className="text-destructive">{error}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" className={COMPACT_BUTTON} onClick={() => remoteClone.close()}>
          {t("cancel")}
        </Button>
        <Button type="submit" className={COMPACT_BUTTON} disabled={!target.ready}>
          {t("cloneOpen")}
        </Button>
      </div>
    </form>
  );
}

/** The address, or a search of the user's repositories under it. */
function RepositoryField({
  text,
  picked,
  onText,
  onPick,
  several,
}: {
  text: string;
  picked: HostRepo | null;
  onText: (text: string) => void;
  onPick: (repo: HostRepo) => void;
  /** Whether the user has more than one account on a host: then each row
   *  names the account. */
  several: (host: string) => boolean;
}) {
  const { t } = useTranslation();
  const { matches, any } = useRepoMatches(text, picked);
  return (
    <div className="space-y-1.5">
      <label className="block text-muted-foreground" htmlFor="remote-clone-url">
        {t("syncRepository")}
      </label>
      <Input
        id="remote-clone-url"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        className="h-8 text-xs"
        placeholder={t(any ? "cloneUrlOrSearch" : "cloneUrlPlaceholder")}
        value={text}
        onChange={(event) => onText(event.target.value)}
      />
      {matches.length > 0 && (
        <ul data-testid="host-repos" className="max-h-44 overflow-y-auto rounded-md border border-border py-1">
          {matches.map((repo) => (
            <li key={`${repo.host} ${repo.fullName}`}>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-2.5 py-1 text-left hover:bg-accent"
                onClick={() => onPick(repo)}
              >
                <span className="min-w-0 flex-1 truncate">{repo.fullName}</span>
                {repo.private && <Lock className="size-3 shrink-0 text-muted-foreground" aria-label={t("clonePrivate")} />}
                <span className="shrink-0 text-muted-foreground">
                  {several(repo.host) && repo.account ? `${repo.account} · ${repo.host}` : repo.host}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The branch and the folder, once there's an address. */
function TargetFields({ target }: { target: CloneTarget }) {
  const { t } = useTranslation();
  const { dest } = target;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <BranchPicker target={target} />
      </div>
      <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" title={dest ?? undefined}>
          {dest ? t("cloneSavesTo", { path: dest }) : t("cloneNoFolder")}
        </span>
        <Link onClick={() => void target.pickParent()}>{t("cloneChange")}</Link>
      </div>
      {target.taken && <p className="text-destructive">{target.taken}</p>}
    </div>
  );
}

/** Why the branches couldn't be read; for a sign-in, the way to Git
 *  accounts (this dialog closes: it reads them again when reopened). */
function BranchProblem({ error }: { error: Error }) {
  const { t } = useTranslation();
  const { remoteClone } = useCore();
  const openSection = useOpenSettingsSection();
  return (
    <p data-clone-problem="" className="min-w-0 text-destructive">
      {error.message}{" "}
      {error instanceof SignInNeeded && (
        <Link
          onClick={() => {
            remoteClone.close();
            openSection(GIT_ACCOUNTS_SECTION);
          }}
        >
          {t("cloneOpenGitAccounts")}
        </Link>
      )}
    </p>
  );
}

function BranchPicker({ target }: { target: CloneTarget }) {
  const { t } = useTranslation();
  const { branches, chosen } = target;
  const names = branches.data?.branches ?? [];
  if (names.length > 0) {
    return (
      <Select value={chosen ?? undefined} onValueChange={target.setBranch}>
        <SelectTrigger className="h-7 w-48 text-xs" aria-label={t("syncBranch")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {names.map((name) => (
            <SelectItem key={name} value={name} className="text-xs">
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (branches.isFetching) return <span className="text-muted-foreground">{t("cloneReadingBranches")}</span>;
  if (branches.error) return <BranchProblem error={branches.error} />;
  return branches.data ? <span className="text-muted-foreground">{t("cloneEmptyRepository")}</span> : null;
}

/** How far a clone is: no counts while the pack downloads. */
function progressOf(progress: GitCloneProgress | null): { label: string; fraction: number | null } {
  if (!progress || progress.phase === "fetching") return { label: "cloneDownloading", fraction: null };
  const fraction = progress.total ? Math.min(1, progress.loaded / progress.total) : null;
  return { label: progress.phase === "checkout" ? "cloneCheckingOut" : "cloneIndexing", fraction };
}

function Cloning({ label, job, onCancel }: { label: string; job: CloneJob; onCancel: () => void }) {
  const { t } = useTranslation();
  const progress = useSyncExternalStore(job.subscribe, job.progress);
  const { label: phase, fraction } = progressOf(progress);
  return (
    <div className="space-y-3 text-xs" data-testid="cloning">
      <DialogHeader>
        <DialogTitle className="text-base">{t("cloneCloning", { repo: label })}</DialogTitle>
        <DialogDescription className="text-xs">{t(phase)}</DialogDescription>
      </DialogHeader>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)}
      >
        <div
          className={cn("h-full rounded-full bg-primary transition-[width]", fraction === null && "w-1/3 animate-pulse")}
          style={fraction === null ? undefined : { width: `${Math.round(fraction * 100)}%` }}
        />
      </div>
      <div className="flex justify-end">
        <Button type="button" variant="ghost" className={COMPACT_BUTTON} onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
}
