/**
 * One thing that needs the user, as its toast shows it: an ask (approval,
 * sign-in, question) is a card with what it is asking and how to answer; a
 * finished or failed turn is a pill that says what it was. A widget's is
 * named by its document first — the file or scratchpad it is in — and a
 * session's by the session. The Everything view shows the same items on
 * their places (place-row.tsx).
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { OpenIntent } from "@notefig/ui/open-intent";
import { cn } from "@notefig/ui/utils";
import { deriveTouchedFiles, PermissionChips } from "@notefig/widgets";
import type { Core } from "@notefig/core";
import { useCore } from "@notefig/core/react";
import { jumpToRound, jumpToTask } from "@/components/agent/jump-to-task";
import { SessionGlyph } from "@/components/agent/session-glyph";
import { FileTypeIcon } from "@/components/editor/file-type-icon";
import { ScratchpadIcon } from "@/components/editor/scratchpad-icon";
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
      {item.isScratchpad ? (
        <ScratchpadIcon className="size-3" />
      ) : item.target.kind === "document" ? (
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

/** What a row is called: the question when the agent asks one, else its
 *  document (a widget's) or its session. */
function itemTitle(item: AttentionItem, t: Translate): string {
  if (item.question) return item.question;
  if (item.target.kind === "document") return getFileName(item.target.id);
  return item.task?.title.trim() || t("attentionUntitled");
}

type Store = Pick<Core["agentStore"], "entriesForTask">;

/** The transcript of the turn an item stands for, while it is in memory
 *  (a restored session's comes back when it is opened). */
function turnEntries(item: AttentionItem, store: Store) {
  if (!item.turnId) return [];
  return store
    .entriesForTask(item.taskId)
    .filter((entry) => entry.turnId === item.turnId);
}

/** The first line of the last thing the session said in that turn. */
export function lastSaid(
  entries: ReturnType<typeof turnEntries>,
): string | undefined {
  const said = entries
    .filter((entry) => entry.type === "assistant" && entry.text)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .at(-1)?.text;
  return said ? previewLine(said) : undefined;
}

/** What it came to when there is nothing it said (a transcript not loaded
 *  since a restart): gone, failed, or finished. */
function silentReason(item: AttentionItem, t: Translate): string {
  if (attentionReason(item) === "unavailable")
    return t("agentSessionUnavailable");
  return item.kind === "error" ? t("agentFailed") : t("attentionFinished");
}

/** What it left behind, in a line: the files it changed, then the start of
 *  what it said — a round's outcome, or the session's last words in that
 *  turn — or, unless `silent` is false, what came of it when it said
 *  nothing. */
export function itemOutcome(
  item: AttentionItem,
  store: Store,
  t: Translate,
  silent = true,
): string {
  // The transcript only for what the item doesn't carry (a widget round's
  // does).
  const entries = () => turnEntries(item, store);
  const changed =
    item.touchedFiles ??
    (item.task
      ? deriveTouchedFiles(entries(), item.task.workspacePath).length
      : 0);
  const said =
    item.preview ??
    lastSaid(entries()) ??
    (silent ? silentReason(item, t) : undefined);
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
  // What the agent said last before asking: what the approval is for.
  const said = item.permission
    ? lastSaid(turnEntries(item, core.agentStore))
    : undefined;
  // A widget's has a line under its title: its project, then its prompt —
  // or its document, when the title is the question it asks. A session's
  // project sits by the time in the header.
  const subtitle =
    item.target.kind !== "document"
      ? null
      : item.question
        ? getFileName(item.target.id)
        : item.prompt;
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
      {/* The title and the line naming where it is read as one. */}
      <div className="flex min-w-0 flex-col gap-0.5">
        <CardHeader
          item={item}
          withProject={item.target.kind !== "document"}
          trailing={trailing}
        />
        {item.target.kind === "document" && (
          <span className="flex min-w-0 items-baseline gap-1.5 text-[0.625rem] text-muted-foreground">
            <ProjectTag workspaceKey={item.workspaceKey} />
            {subtitle && (
              <span className="min-w-0 truncate text-muted-foreground/70">
                · {subtitle}
              </span>
            )}
          </span>
        )}
      </div>
      {said && (
        <span
          title={said}
          data-attention-said
          className="truncate text-muted-foreground"
        >
          {said}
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
        data-attention-title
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
        {withProject && trailing === undefined && (
          <span aria-hidden="true">·</span>
        )}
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
  return (
    <>
      <code
        title={permission.title}
        className="block truncate rounded-[5px] bg-foreground/[0.06] px-2 py-1.5 font-mono text-[0.65rem] text-foreground/90"
      >
        {permission.title}
      </code>
      <PermissionChips
        request={permission}
        // A size down from the widget's, like the card's own text.
        className="min-w-0 max-w-full px-1.5 text-[0.6875rem]"
        onAnswer={(optionId) =>
          agents.task(taskId).respondPermission(permission.id, {
            outcome: { outcome: "selected", optionId },
          })
        }
      />
    </>
  );
}

/**
 * A finished or failed turn — the notification's pill: its mark and status
 * dot and what it was, then how it ended, what it changed and the start of
 * what it said. Opens where the result is.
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
  const outcome = [
    t(REASON_KEYS[reason]),
    itemOutcome(item, core.agentStore, t, false),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      role="button"
      tabIndex={0}
      data-attention-pill={reason}
      title={outcome}
      onClick={() => jumpToItem(core, item)}
      onKeyDown={(event) => {
        // Enter on the × inside is its own, not the pill's.
        if (event.key === "Enter" && event.target === event.currentTarget)
          jumpToItem(core, item);
      }}
      className={cn(
        "flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border border-border/70 bg-muted/40 py-1.5 pe-1.5 ps-2.5 text-[0.625rem] hover:bg-accent/60",
        className,
      )}
    >
      <ItemGlyph item={item} reason={reason} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate">{itemTitle(item, t)}</span>
        <span data-attention-outcome className="truncate text-muted-foreground">
          {outcome}
        </span>
      </span>
      {trailing ?? (
        <span className="shrink-0 text-muted-foreground/70">
          {formatTimeAgoShort(item.since)}
        </span>
      )}
    </div>
  );
}

/** An item as the notification shows it: an ask as its card (answerable
 *  there), anything else as its pill. */
export function AttentionNotificationItem(props: {
  item: AttentionItem;
  trailing?: ReactNode;
  className?: string;
}) {
  return props.item.ask ? <AttentionCard {...props} /> : <AttentionPill {...props} />;
}
