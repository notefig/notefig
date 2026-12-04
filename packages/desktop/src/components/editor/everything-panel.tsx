import { type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenu, ContextMenuTrigger } from "@notefig/ui/context-menu";
import { OpenInNewTabContextMenu } from "@notefig/ui/open-in-new-tab-item";
import { RevealInFolderMenuItem } from "./reveal-in-folder";
import { openIntentOf, type OpenIntent } from "@notefig/ui/open-intent";
import { cn } from "@notefig/ui/utils";
import { jumpToRound } from "@/components/agent/jump-to-task";
import { SessionRowMenu } from "@/components/agent/sessions-panel";
import {
  StatusGlyph,
  taskGlyphState,
  turnGlyphState,
} from "@/components/agent/status-glyph";
import { ScratchpadIcon } from "@/components/editor/scratchpad-icon";
import { useCore } from "@notefig/core/react";
import {
  describeTaskMeta,
  useAgentSessionList,
  useAgentTaskRowsById,
  type AgentTaskMeta,
  type AgentTaskRow,
} from "@/modules/agents/react";
import { agentTabId } from "@/modules/tabs";
import { SessionGlyph } from "@/components/agent/session-glyph";
import { FileTypeIcon } from "@/components/editor/file-type-icon";
import { IconSwap } from "@notefig/ui/icon-swap";
import { useAttention } from "@/hooks/use-attention";
import type { Attention } from "@/utils/attention";
import {
  describePromptRound,
  isLiveRound,
  type PromptRound,
} from "@/modules/prompt-rounds";
import { usePromptRounds } from "@/modules/prompt-rounds/react";
import { type RecentDocument } from "@/modules/recent-documents";
import { useRecentDocuments } from "@/modules/recent-documents/react";
import { deriveProjectName } from "@/hooks/use-recent-projects";
import { formatTimeAgoShort } from "@/utils/format";
import { getDirectoryPath, getFileName } from "@/utils/fs";
import { relativeTreePath, workspaceKey } from "@/utils/path";
import {
  ARRIVE_CLASS,
  AttentionSections,
  SectionTitle,
} from "@/components/attention/attention-sections";
import { ProjectTag } from "@/components/attention/attention-item";
import {
  RunningSection,
  useRunningTurns,
} from "@/components/attention/running-section";

/** Rows in Recent, and what each kind fetches before they are merged. */
const RECENT_SHOWN = 14;

interface EverythingPanelProps {
  activeTabId: string | null;
}

/**
 * The command-center view over every open workspace, as one list: what is
 * running, then everything that responded since the user last looked — a
 * question, a failure, a finished turn — then what they were working with
 * most recently, by project. Opening an item that needs attention is seeing
 * it, so it drops into Recent.
 */
export function EverythingPanel({ activeTabId }: EverythingPanelProps) {
  const attention = useAttention();
  const { items: recent, liveDocuments } = useRecentItems(attention);
  const running = useRunningTurns();

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 py-3">
      {/* Mounted only while something runs: its clock ticks every second. */}
      {running.length > 0 && <RunningSection turns={running} />}
      <AttentionSections items={attention.items} idle={running.length === 0} />
      {recent.length > 0 && (
        <RecentSection
          items={recent}
          liveDocuments={liveDocuments}
          activeTabId={activeTabId}
        />
      )}
    </div>
  );
}

type RecentItem = { key: string; at: number } & (
  | { kind: "round"; round: PromptRound }
  | { kind: "session"; meta: AgentTaskMeta }
  | { kind: "document"; document: RecentDocument }
);

/** Prompts, sessions and documents, newest first — minus what is running
 *  or listed under Needs attention, which drop in here once done and seen —
 *  and the documents a round is running in, which keep a running mark. */
function useRecentItems(attention: Pick<Attention, "byRound" | "byTask">): {
  items: RecentItem[];
  liveDocuments: ReadonlySet<string>;
} {
  const rounds = usePromptRounds(RECENT_SHOWN);
  const liveDocuments = new Set(
    rounds.filter(isLiveRound).map((round) => round.documentPath),
  );
  const sessions = useAgentSessionList(RECENT_SHOWN);
  const documents = useRecentDocuments(RECENT_SHOWN);
  const items: RecentItem[] = [
    ...rounds
      // Running ones are listed under Running; what needs attention, above.
      .filter(
        (round) => !isLiveRound(round) && !attention.byRound.has(round.turnId),
      )
      .map((round) => ({
        kind: "round" as const,
        key: `round:${round.turnId}`,
        at: round.startedAt,
        round,
      })),
    ...sessions
      .filter(
        (meta) => !meta.isRunning && !attention.byTask.has(meta.task.taskId),
      )
      .map((meta) => ({
        kind: "session" as const,
        key: `session:${meta.task.taskId}`,
        at: meta.task.updatedAt,
        meta,
      })),
    ...documents.map((document) => ({
      kind: "document" as const,
      key: `document:${document.path}`,
      at: document.lastOpenedAt,
      document,
    })),
  ];
  return {
    items: items.sort((a, b) => b.at - a.at).slice(0, RECENT_SHOWN),
    liveDocuments,
  };
}

/** Rows here are rounded — a list of pills in the card, not a table. */
function navRowClass(active?: boolean): string {
  return cn(
    "flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2 py-2 text-start text-[0.71875rem] transition-colors",
    ARRIVE_CLASS,
    active ? "bg-accent" : "hover:bg-accent/50",
  );
}

/** One line of text tall, so the glyph centres on the row's first line. */
const GLYPH_SLOT_CLASS =
  "flex h-4 w-3 shrink-0 items-center justify-center text-muted-foreground";

/**
 * The one row shape Recent uses: a leading glyph; the label with a short
 * trailing note; under it, the project and where the item lives. A row that opens
 * something opens it the way the file tree does — a click in place of the
 * tab in front, Mod+click in a new tab — and offers the same on its
 * right-click menu.
 */
function NavRow(
  props: NavRowProps & {
    onOpen?: (intent: OpenIntent) => void;
    /** The file the row stands for: its menu also shows it in the file
     *  manager. */
    path?: string;
  },
) {
  const { t } = useTranslation();
  const { onOpen, path, ...row } = props;
  if (!onOpen) return <NavRowButton {...row} />;
  return (
    <OpenInNewTabContextMenu
      label={t("openInNewTab")}
      onOpenInNewTab={() => onOpen("new-tab")}
      items={path && <RevealInFolderMenuItem path={path} />}
    >
      <NavRowButton {...row} onClick={(event) => onOpen(openIntentOf(event))} />
    </OpenInNewTabContextMenu>
  );
}

interface NavRowProps {
  leading: ReactNode;
  label: string;
  trailing?: ReactNode;
  /** The second line: project · where the item lives. */
  detail?: ReactNode;
  active?: boolean;
  title?: string;
  onClick?: (event: MouseEvent) => void;
}

function NavRowButton({
  leading,
  label,
  trailing,
  detail,
  active,
  title,
  onClick,
  ...trigger
}: NavRowProps) {
  return (
    <button
      // A context-menu trigger's own handlers (asChild) come through here.
      {...trigger}
      type="button"
      onClick={onClick}
      title={title ?? label}
      aria-current={active ? "true" : undefined}
      className={navRowClass(active)}
    >
      <span className={GLYPH_SLOT_CLASS}>{leading}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {trailing !== undefined && (
            <span className="shrink-0 text-[0.65625rem] text-muted-foreground/80">
              {trailing}
            </span>
          )}
        </span>
        {detail && (
          <span className="min-w-0 truncate text-[0.65625rem] text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
    </button>
  );
}

/** The second line every Recent row carries: its project, then what
 *  places it — the folder a file sits in, the document a prompt ran in, a
 *  session's state or how many prompts it has had. */
function contextLine(
  workspacePath: string,
  context?: string | null,
): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <ProjectTag workspaceKey={workspaceKey(workspacePath)} />
      {context && (
        <span className="min-w-0 truncate text-muted-foreground/60">
          · {context}
        </span>
      )}
    </span>
  );
}

/** The folder a file sits in, from its project's root; empty at the root. */
function folderIn(workspacePath: string, path: string): string {
  const relative = relativeTreePath(workspacePath, path);
  if (!relative) return "";
  return getDirectoryPath(relative).replace(/^\/+/, "");
}

/** Prompts, sessions, files and scratchpads in one list, newest first,
 *  each led by what kind of thing it is, its project and place under it. */
function RecentSection({
  items,
  liveDocuments,
  activeTabId,
}: {
  items: RecentItem[];
  /** Documents with a round in flight: their rows show it. */
  liveDocuments: ReadonlySet<string>;
  activeTabId: string | null;
}) {
  // Each round's session, for its mark: one query for all the rows.
  const roundTaskIds = [
    ...new Set(
      items.flatMap((item) =>
        item.kind === "round" ? [item.round.taskId] : [],
      ),
    ),
  ];
  const roundSessions = new Map(
    useAgentTaskRowsById(roundTaskIds).map((task) => [task.taskId, task]),
  );

  const { t } = useTranslation();
  return (
    <section className="flex shrink-0 flex-col pt-5">
      <SectionTitle>{t("everythingRecent")}</SectionTitle>
      {items.map(renderRecent)}
    </section>
  );

  function renderRecent(item: RecentItem) {
    switch (item.kind) {
      case "round":
        return (
          <PromptRoundRow
            key={item.key}
            round={item.round}
            session={roundSessions.get(item.round.taskId)}
          />
        );
      case "session":
        return (
          <SessionRecentRow
            key={item.key}
            meta={item.meta}
            active={agentTabId(item.meta.task.taskId) === activeTabId}
          />
        );
      case "document":
        return (
          <RecentDocumentRow
            key={item.key}
            document={item.document}
            active={item.document.path === activeTabId}
            live={liveDocuments.has(item.document.path)}
          />
        );
    }
  }
}

/** A prompt-widget round: the prompt, its state, and a jump back to the
 *  widget in its document. */
function PromptRoundRow({
  round,
  session,
}: {
  round: PromptRound;
  /** The round's session: its mark is the row's icon once it settles. */
  session: AgentTaskRow | undefined;
}) {
  const core = useCore();
  const documentName = getFileName(round.documentPath);
  return (
    <NavRow
      leading={
        <SessionGlyph state={turnGlyphState(round.status)} session={session} />
      }
      label={round.prompt || documentName}
      trailing={
        describePromptRound(round) ?? formatTimeAgoShort(round.startedAt)
      }
      detail={contextLine(round.workspacePath, documentName)}
      onOpen={(intent) => jumpToRound(core, round, { intent })}
    />
  );
}

/** A session: its state as its mark, its chat tab on a click, the session
 *  actions on its right-click menu (as in the sessions panel). */
function SessionRecentRow({
  meta,
  active,
}: {
  meta: AgentTaskMeta;
  active: boolean;
}) {
  const { tabs } = useCore();
  const { t } = useTranslation();
  const { task } = meta;
  const open = (intent: OpenIntent) => tabs.openAgent(task.taskId, { intent });
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <NavRowButton
          leading={<SessionGlyph state={taskGlyphState(task)} session={task} />}
          label={task.title.trim() || t("attentionUntitled")}
          trailing={formatTimeAgoShort(task.updatedAt)}
          detail={contextLine(
            task.workspacePath,
            describeTaskMeta(meta) ??
              (task.promptCount
                ? t("everythingPrompts", { count: task.promptCount })
                : null),
          )}
          active={active}
          onClick={(event) => open(openIntentOf(event))}
        />
      </ContextMenuTrigger>
      <SessionRowMenu task={task} onOpenInNewTab={() => open("new-tab")} />
    </ContextMenu>
  );
}

function RecentDocumentRow({
  document,
  active,
  live,
}: {
  document: RecentDocument;
  active: boolean;
  /** A prompt round is running in this document. */
  live: boolean;
}) {
  const { tabs } = useCore();
  const project = deriveProjectName(document.workspacePath);
  return (
    <NavRow
      leading={
        // A file is its file icon, a scratchpad its own; while a round runs
        // in it, the running glyph, swapped in and out like a session's.
        <IconSwap swapKey={live ? "running" : "file"}>
          {live ? (
            <StatusGlyph state="running" />
          ) : document.isScratchpad ? (
            <ScratchpadIcon className="size-3" />
          ) : (
            <FileTypeIcon path={document.path} className="size-3.5" />
          )}
        </IconSwap>
      }
      label={getFileName(document.path)}
      detail={contextLine(
        document.workspacePath,
        document.isScratchpad
          ? null
          : folderIn(document.workspacePath, document.path),
      )}
      trailing={formatTimeAgoShort(document.lastOpenedAt)}
      title={`${document.path} · ${project}`}
      active={active}
      onOpen={(intent) => tabs.open(document.path, { intent })}
      path={document.path}
    />
  );
}
