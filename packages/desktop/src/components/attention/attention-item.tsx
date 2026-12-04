/**
 * One thing that needs the user, drawn the same way wherever it shows — the
 * Everything view's list and the notification at the foot of the sidebar.
 * An ask (approval, sign-in, question) is a card with what it is asking and
 * how to answer; a finished or failed turn is a row that says why it is
 * here, where it happened, and what it changed.
 */
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { OpenInNewTabContextMenu } from "@notefig/ui/open-in-new-tab-item";
import { openIntentOf, type OpenIntent } from "@notefig/ui/open-intent";
import { cn } from "@notefig/ui/utils";
import { choiceChipBaseClass, deriveTouchedFiles } from "@notefig/widgets";
import type { PermissionOption } from "@notefig/shared/agent";
import type { Core } from "@notefig/core";
import { useCore } from "@notefig/core/react";
import { jumpToRound, jumpToTask } from "@/components/agent/jump-to-task";
import { SessionGlyph } from "@/components/agent/session-glyph";
import { FileTypeIcon } from "@/components/editor/file-type-icon";
import { deriveProjectName } from "@/hooks/use-recent-projects";
import {
  attentionReason,
  type AttentionItem,
  type AttentionReason,
} from "@/utils/attention";
import { formatTimeAgoShort, previewLine } from "@/utils/format";
import { getFileName } from "@/utils/fs";

type Translate = (key: string, options?: Record<string, unknown>) => string;

const REASON_KEYS: Record<AttentionReason, string> = {
  approval: "attentionApproval",
  "sign-in": "attentionSignInNeeded",
  question: "attentionQuestion",
  failed: "attentionFailed",
  unavailable: "attentionUnavailable",
  finished: "attentionFinished",
};

/** Asks and failures are the warning colour; a finished turn is calm. */
function reasonDot(reason: AttentionReason): string {
  return reason === "finished" ? "bg-success" : "bg-warning";
}

/** The project an item belongs to, by name. */
export function ProjectTag({
  workspaceKey,
  className,
}: {
  workspaceKey: string;
  className?: string;
}) {
  return (
    <span className={cn("shrink-0", className)}>
      {deriveProjectName(workspaceKey)}
    </span>
  );
}

/**
 * What the item is — its document's file icon, or the session's own mark —
 * with a dot in the colour of why it is here. The reason is named for
 * screen readers and on hover, never spelled out in the row.
 */
function ItemGlyph({
  item,
  reason,
}: {
  item: AttentionItem;
  reason: AttentionReason;
}) {
  const core = useCore();
  const { t } = useTranslation();
  const label = t(REASON_KEYS[reason]);
  const session = item.task ?? core.agentStore.tasks.get(item.taskId);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="relative flex h-4 w-3.5 shrink-0 items-center justify-center text-muted-foreground"
    >
      {item.target.kind === "document" ? (
        <FileTypeIcon path={item.target.id} className="size-3.5" />
      ) : (
        <SessionGlyph state="done" session={session} />
      )}
      <span
        aria-hidden="true"
        className={cn(
          "absolute -bottom-0.5 -end-1 size-1.5 rounded-full ring-2 ring-card",
          reasonDot(reason),
        )}
      />
    </span>
  );
}

/** An approval's options by what they do — short enough for the sidebar;
 *  the agent's own wording is the button's tooltip. */
const OPTION_KEYS: Partial<Record<PermissionOption["kind"], string>> = {
  allow_once: "attentionAllow",
  allow_always: "attentionAllowAlways",
  reject_once: "attentionDeny",
  reject_always: "attentionDeny",
};

/** What a row is called: the request when the agent is asking, else the
 *  session's title or the widget round's prompt. */
function itemTitle(item: AttentionItem, t: Translate): string {
  if (item.question) return item.question;
  if (item.target.kind === "document")
    return item.prompt || getFileName(item.target.id);
  return item.task?.title.trim() || t("attentionUntitled");
}

type Store = Pick<Core["agentStore"], "entriesForTask">;

/** The transcript of the turn a session's item stands for, while it is in
 *  memory (a restored session's comes back when it is opened). */
function turnEntries(item: AttentionItem, store: Store) {
  if (item.target.kind !== "task" || !item.turnId) return [];
  return store
    .entriesForTask(item.taskId)
    .filter((entry) => entry.turnId === item.turnId);
}

/** The first line of the last thing the session said in that turn. */
function lastSaid(entries: ReturnType<typeof turnEntries>): string | undefined {
  const said = entries
    .filter((entry) => entry.type === "assistant" && entry.text)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .at(-1)?.text;
  return said ? previewLine(said) : undefined;
}

/** Why there is nothing it said: the session is gone, or the turn failed. */
function silentReason(item: AttentionItem, t: Translate): string | undefined {
  if (attentionReason(item) === "unavailable")
    return t("agentSessionUnavailable");
  return item.kind === "error" ? t("agentFailed") : undefined;
}

/** What it left behind, in a line: the files it changed, then the start of
 *  what it said — a round's outcome, or the session's last words in that
 *  turn — or what went wrong. */
function itemOutcome(item: AttentionItem, store: Store, t: Translate): string {
  const entries = turnEntries(item, store);
  const changed =
    item.touchedFiles ??
    (item.task
      ? deriveTouchedFiles(entries, item.task.workspacePath).length
      : 0);
  const said = item.preview ?? lastSaid(entries) ?? silentReason(item, t);
  return [
    changed > 0 ? t("attentionFilesChanged", { count: changed }) : undefined,
    said,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Where an item is looked at (or answered): a widget round's document —
 *  its widget when mounted this run — else the session, through its widget
 *  when it has one. */
export function jumpToItem(
  core: Parameters<typeof jumpToTask>[0],
  item: AttentionItem,
  intent: OpenIntent = "replace",
) {
  if (item.target.kind === "document" && item.turnId) {
    jumpToRound(
      core,
      {
        taskId: item.taskId,
        turnId: item.turnId,
        documentPath: item.target.id,
      },
      { intent },
    );
    return;
  }
  jumpToTask(core, item.taskId, { turnId: item.turnId, intent });
}

/** The board's button shapes: equal widths across the card, the first
 *  (the one the agent proposes) filled. */
/** Every answer in a card is the prompt widget's choice chip: small,
 *  bordered, rounded. The proposed one (Allow) wears the chip's picked look. */
const CHIP = cn(
  choiceChipBaseClass,
  // A size down from the widget's, like the card's own text.
  "min-w-0 max-w-full cursor-pointer px-1.5 text-[0.6875rem] transition-colors hover:bg-accent hover:text-foreground",
);
const CHIP_PROPOSED = "border-foreground/30 bg-accent text-foreground";

/**
 * An ask, as a card: what is asking and in which project on top, then what
 * exactly it asks — the command an approval would run, a question's options
 * — and, for an approval, the agent's own options to answer it with here.
 * The card itself opens where the item is answered: a sign-in in its
 * session, a question (read here as far as it fits) in its prompt widget,
 * which carries its choices and sends the reply.
 */
export function AttentionCard({
  item,
  trailing,
  className,
}: {
  item: AttentionItem;
  /** Replaces the card's time in its header (the notification's pager). */
  trailing?: ReactNode;
  className?: string;
}) {
  const core = useCore();
  const open = () => jumpToItem(core, item);
  // The project has a line of its own beside a file name; alone, it sits by
  // the time (or the notification's pager) in the header.
  const fileName =
    item.target.kind === "document" ? getFileName(item.target.id) : null;
  return (
    <div
      role="button"
      tabIndex={0}
      data-attention-card={attentionReason(item)}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget)
          open();
      }}
      className={cn(
        "flex cursor-pointer flex-col gap-2 rounded-[9px] border border-border/70 bg-muted/40 px-2.5 py-2.5 text-[0.6875rem] transition-colors hover:border-border",
        className,
      )}
    >
      <CardHeader item={item} withProject={!fileName} trailing={trailing} />
      {fileName && (
        <span className="flex min-w-0 items-baseline gap-1.5 text-[0.625rem] text-muted-foreground">
          <ProjectTag workspaceKey={item.workspaceKey} />
          <span className="min-w-0 truncate text-muted-foreground/70">
            · {fileName}
          </span>
        </span>
      )}
      {item.permission && (
        <Approval taskId={item.taskId} permission={item.permission} />
      )}
    </div>
  );
}

/** The card's first line: its mark, what is asking, and its project (when
 *  it has no line of its own) by the time or the pager. */
function CardHeader({
  item,
  withProject,
  trailing,
}: {
  item: AttentionItem;
  withProject: boolean;
  trailing?: ReactNode;
}) {
  const { t } = useTranslation();
  const title = itemTitle(item, t);
  return (
    <div className="flex min-w-0 items-start gap-2">
      <ItemGlyph item={item} reason={attentionReason(item)} />
      <span
        title={title}
        // The title keeps a good part of the line; the project gives way
        // first, and the time or the pager never does.
        className={cn(
          "min-w-[40%] flex-1 font-medium",
          item.question ? "line-clamp-3 leading-snug" : "truncate",
        )}
      >
        {title}
      </span>
      {withProject && (
        <ProjectTag
          workspaceKey={item.workspaceKey}
          className="min-w-0 shrink truncate text-[0.625rem] text-muted-foreground"
        />
      )}
      <span className="flex shrink-0 items-center gap-1 text-[0.625rem] text-muted-foreground/70">
        {withProject && trailing === undefined && <span aria-hidden="true">·</span>}
        {trailing ?? formatTimeAgoShort(item.since)}
      </span>
    </div>
  );
}

/** What an approval would let the agent do, and the agent's own options to
 *  answer it with — here, without opening the session. */
function Approval({
  taskId,
  permission,
}: {
  taskId: string;
  permission: NonNullable<AttentionItem["permission"]>;
}) {
  const { agents } = useCore();
  const { t } = useTranslation();
  const options = permission.options as PermissionOption[];
  return (
    <>
      <code
        title={permission.title}
        className="block truncate rounded-[5px] bg-foreground/[0.06] px-2 py-1.5 font-mono text-[0.65rem] text-foreground/90"
      >
        {permission.title}
      </code>
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => (
          <button
            key={option.optionId}
            type="button"
            title={option.name}
            className={cn(CHIP, option.kind === "allow_once" && CHIP_PROPOSED)}
            onClick={(event) => {
              // Answering here is not opening the session.
              event.stopPropagation();
              agents.task(taskId).respondPermission(permission.id, {
                outcome: { outcome: "selected", optionId: option.optionId },
              });
            }}
          >
            {t(OPTION_KEYS[option.kind] ?? "", { defaultValue: option.name })}
          </button>
        ))}
      </div>
    </>
  );
}

/**
 * A finished or failed turn in one line — the notification's pill: its
 * mark and status dot, what it was, what it changed. Opens where the
 * result is.
 */
export function AttentionPill({
  item,
  trailing,
  className,
}: {
  item: AttentionItem;
  trailing?: ReactNode;
  className?: string;
}) {
  const core = useCore();
  const { t } = useTranslation();
  const reason = attentionReason(item);
  const outcome = itemOutcome(item, core.agentStore, t);
  return (
    <div
      role="button"
      tabIndex={0}
      data-attention-pill={reason}
      title={outcome || undefined}
      onClick={() => jumpToItem(core, item)}
      onKeyDown={(event) => {
        // Enter on the pager or × inside is theirs, not the pill's.
        if (event.key === "Enter" && event.target === event.currentTarget)
          jumpToItem(core, item);
      }}
      className={cn(
        "flex h-[30px] min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border/70 bg-muted/40 pe-1.5 ps-2.5 text-[0.625rem] hover:bg-accent/60",
        className,
      )}
    >
      <ItemGlyph item={item} reason={reason} />
      <span className="min-w-0 flex-1 truncate">{itemTitle(item, t)}</span>
      {trailing ?? (
        <span className="shrink-0 text-muted-foreground/70">
          {formatTimeAgoShort(item.since)}
        </span>
      )}
    </div>
  );
}

/**
 * A finished or failed turn, as a row: its status as an icon, what it was,
 * how many turns it stands for, its project, and what it changed or said.
 * Opens where the result is, the way every row in the sidebar opens.
 */
export function AttentionRow({
  item,
  className,
}: {
  item: AttentionItem;
  className?: string;
}) {
  const core = useCore();
  const { t } = useTranslation();
  const reason = attentionReason(item);
  const outcome = itemOutcome(item, core.agentStore, t);
  const open = (intent: OpenIntent) => jumpToItem(core, item, intent);
  return (
    <OpenInNewTabContextMenu
      label={t("openInNewTab")}
      onOpenInNewTab={() => open("new-tab")}
    >
      <div
        role="button"
        tabIndex={0}
        data-attention-row={reason}
        onClick={(event: MouseEvent) => open(openIntentOf(event))}
        onKeyDown={(event) => {
          if (event.key === "Enter") open("replace");
        }}
        className={cn(
          "flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-2 text-start text-[0.6875rem] transition-colors hover:bg-accent/50",
          className,
        )}
      >
        <ItemGlyph item={item} reason={reason} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate">
              {itemTitle(item, t)}
            </span>
            {item.turns !== undefined && (
              <span className="shrink-0 rounded-full bg-muted px-1.5 text-[0.625rem] leading-4 text-muted-foreground">
                {item.turns}
              </span>
            )}
            <span className="shrink-0 text-[0.625rem] text-muted-foreground/70">
              {formatTimeAgoShort(item.since)}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-[0.625rem] text-muted-foreground">
            <ProjectTag workspaceKey={item.workspaceKey} />
            {outcome && (
              <span className="min-w-0 truncate text-muted-foreground/60">
                {outcome}
              </span>
            )}
          </span>
        </span>
      </div>
    </OpenInNewTabContextMenu>
  );
}
