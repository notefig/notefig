/**
 * "Open from remote", mounted once in App and opened from the add-workspace
 * menu or the command palette (`core.remoteClone.open()`).
 *
 * One form: the repository (a pasted address, or one of the user's own,
 * filtered as they type), its branch, the folder it goes into
 * (`<Documents>/Notefig/<repo>` unless they pick another parent) and how it
 * signs in. Opening clones it with progress in place, then enters the
 * project, and syncs it on this device if the project syncs.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { GitBranch, Lock } from "lucide-react";
import { isHttpsRemote, isSshRemote, remoteLabel, type GitCloneProgress } from "@notefig/git";
import { Button } from "@notefig/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@notefig/ui/dialog";
import { Input } from "@notefig/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@notefig/ui/select";
import { cn } from "@notefig/ui/utils";
import { useCore } from "@notefig/core/react";
import type { HostRepo } from "@/adapters/platform-adapter.interface";
import { Link } from "@/components/sync/controls";
import { RemoteCredential } from "@/components/sync/credential";
import { useOpenProject } from "@/hooks/use-open-project";
import { path as pathutil } from "@/utils/path";
import { CloneCancelled, SHALLOW_ABOVE_KB, repoNameOf, type CloneInput, type CloneJob } from "./remote-clone";

/** A typed address is read once typing pauses. */
const TYPING_PAUSE_MS = 400;
const COMPACT_BUTTON = "h-7 px-2.5 text-xs";

/** Whether the dialog is open, live. */
export function useOpenFromRemoteOpen(): boolean {
  const { remoteClone } = useCore();
  return useSyncExternalStore(remoteClone.subscribe, remoteClone.isOpen);
}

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

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const isRemoteUrl = (text: string) => isHttpsRemote(text.trim()) || isSshRemote(text.trim());

/** The user's repositories whose name has `text` in it, while it isn't
 *  an address; none once one is picked. */
function useMatches(text: string, picked: HostRepo | null): { matches: HostRepo[]; any: boolean } {
  const { platform } = useCore();
  const hostRepos = useQuery({ queryKey: ["host-repos"], queryFn: () => platform.credentials.hostRepos(), staleTime: 60_000 });
  const repos = useMemo(() => (hostRepos.data ?? []).flatMap((listing) => listing.repos), [hostRepos.data]);
  const query = text.trim().toLowerCase();
  const hidden = picked !== null || isRemoteUrl(query);
  const matches = hidden ? [] : repos.filter((repo) => repo.fullName.toLowerCase().includes(query)).slice(0, 50);
  return { matches, any: repos.length > 0 };
}

/**
 * Where a clone of `url` goes and what it would check out: the folder
 * (`<parent>/<repo>`), whether it's free, the remote's branches (read
 * again after a credential change) and the one chosen.
 */
function useCloneTarget(url: string | null) {
  const { t } = useTranslation();
  const { remoteClone, platform } = useCore();
  const [parent, setParent] = useState<string | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const defaultParent = useQuery({ queryKey: ["remote-clone-parent"], queryFn: () => remoteClone.defaultParent(), staleTime: Infinity });
  const folder = parent ?? defaultParent.data ?? null;
  const dest = url && folder ? pathutil.join(folder, repoNameOf(url)) : null;
  const branches = useQuery({
    queryKey: ["remote-clone-branches", url, dest, round],
    queryFn: () => remoteClone.branches(url!, dest!),
    enabled: dest !== null,
    retry: false,
  });
  const taken = useQuery({ queryKey: ["remote-clone-dest", dest], queryFn: () => remoteClone.checkDest(dest!), enabled: dest !== null });
  // The remote's default branch, until the user picks another.
  useEffect(() => setBranch(null), [url]);
  const chosen = branch ?? branches.data?.head ?? branches.data?.branches[0] ?? null;
  return {
    dest,
    branches,
    taken: taken.data ?? null,
    chosen,
    setBranch,
    ready: chosen !== null && dest !== null && taken.data === null && !branches.isFetching,
    credentialChanged: () => setRound((r) => r + 1),
    pickParent: async () => {
      const next = await platform.ui.pickDirectory(t("cloneChooseParent"));
      if (next) setParent(next);
    },
  };
}

/** Clone, then enter the project and sync it here if it syncs. While a
 *  clone runs, the form gives way to its progress. */
function useStartClone() {
  const core = useCore();
  const openProject = useOpenProject();
  const [job, setJob] = useState<CloneJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Closing the dialog however it closes (Escape, outside) stops a clone
  // still running; one that finished ignores it.
  const running = useRef<CloneJob | null>(null);
  useEffect(() => () => running.current?.cancel(), []);

  const start = async (input: CloneInput) => {
    setError(null);
    const started = core.remoteClone.start(input);
    setJob(started);
    running.current = started;
    const failed = await started.done.then(() => null, (thrown: unknown) => thrown);
    running.current = null;
    if (failed instanceof CloneCancelled) return;
    if (failed) {
      setJob(null);
      setError(failed instanceof Error ? failed.message : String(failed));
      return;
    }
    core.remoteClone.close();
    if (!(await openProject(input.dest))) return;
    // Opening it from its remote is this device's answer: a project that
    // syncs syncs here. If this device can't push, the Remote tool asks.
    const sync = core.workspace(input.dest).sync;
    await sync.whenReady();
    if (sync.state().setup === "ask") await sync.turnOn().catch(() => {});
  };
  return { job, error, start };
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
        onPick={(repo) => {
          setPicked(repo);
          setText(repo.url);
        }}
      />
      {url && <TargetFields url={url} target={target} />}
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
}: {
  text: string;
  picked: HostRepo | null;
  onText: (text: string) => void;
  onPick: (repo: HostRepo) => void;
}) {
  const { t } = useTranslation();
  const { matches, any } = useMatches(text, picked);
  return (
    <div className="space-y-1.5">
      <label className="text-muted-foreground" htmlFor="remote-clone-url">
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
                <span className="shrink-0 text-muted-foreground">{repo.host}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The branch, the folder and the sign-in, once there's an address. */
function TargetFields({ url, target }: { url: string; target: ReturnType<typeof useCloneTarget> }) {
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
      {dest && (
        <div className="text-muted-foreground">
          {isSshRemote(url) ? (
            t("syncCredential-ssh")
          ) : (
            // A credential found for another address doesn't carry over.
            <RemoteCredential key={url} url={url} repo={dest} onChanged={target.credentialChanged} />
          )}
        </div>
      )}
    </div>
  );
}

function BranchPicker({ target }: { target: ReturnType<typeof useCloneTarget> }) {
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
  if (branches.error) return <span className="text-destructive">{branches.error.message}</span>;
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
