/**
 * The app's status for outside the window — the Everything view's model,
 * cut to what a glance can take: the newest few prompts, recent files and
 * sessions, each marked as its sidebar row is, plus the general ways in.
 * Derived here, from the same hooks the sidebar reads, and handed to the
 * platform through `ui.publishAppStatus`; nothing here knows what the
 * platform draws it as.
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppStatus,
  AppStatusAction,
  AppStatusSection,
  StatusMark,
} from "@/adapters/platform-adapter.interface";
import {
  jumpToRound,
  jumpToTask,
  type Jumper,
} from "@/components/agent/jump-to-task";
import {
  attentionGlyphState,
  taskGlyphState,
  turnGlyphState,
} from "@/components/agent/status-glyph";
import {
  describeTaskMeta,
  useAgentSessionList,
  type AgentTaskMeta,
} from "@/modules/agents/react";
import { useAttention } from "@/hooks/use-attention";
import { type Attention, type AttentionItem } from "@/utils/attention";
import {
  MAX_PROMPT_ROUNDS,
  describePromptRound,
  isLiveRound,
  isShownRound,
  type PromptRound,
} from "@/modules/prompt-rounds";
import { usePromptRounds } from "@/modules/prompt-rounds/react";
import { type RecentDocument } from "@/modules/recent-documents";
import { useRecentDocuments } from "@/modules/recent-documents/react";
import type { WorkspaceScratchpads } from "@/modules/scratchpads";
import { useCore, useWorkspaceModule } from "@notefig/core/react";
import { useOpenProjectFromPicker } from "@/hooks/use-open-project";
import { deriveProjectName } from "@/hooks/use-recent-projects";
import type { TabsApi } from "@/modules/tabs";
import { getFileName } from "@/utils/fs";

/** Rows per section: a glance, not the sidebar. */
export const APP_STATUS_ROWS = 3;
/** A prompt's first line can run long; the menu should not. */
const LABEL_CHARS = 48;

/** Where an entry opens into. Absent (the welcome screen), there is
 *  nothing to open an entry into, so nothing is listed. */
export type AppStatusTabs = Jumper["tabs"];

export interface AppStatusHost {
  /** The focused workspace's scratchpads — where a new one goes; null on
   *  welcome. */
  scratchpads: Pick<WorkspaceScratchpads, "createAndOpen"> | null;
  tabs: AppStatusTabs | null;
  /** Where a round's widget is, for an entry's jump. */
  promptWidgets: Jumper["promptWidgets"];
  promptRounds: Jumper["promptRounds"];
  openWorkspace: () => void;
  openSettings: () => void;
}

export interface AppStatusInputs {
  host: AppStatusHost;
  /** Every round, live first: a document's "running" is read off all of
   *  them, not just the few listed. */
  rounds: PromptRound[];
  sessions: AgentTaskMeta[];
  documents: RecentDocument[];
  attention: Pick<Attention, "items" | "overall" | "byRound" | "byTask">;
  t: (key: string) => string;
}

function clip(label: string): string {
  return label.length > LABEL_CHARS
    ? `${label.slice(0, LABEL_CHARS - 1)}…`
    : label;
}

function roundMark(
  round: PromptRound,
  attention: AppStatusInputs["attention"],
): StatusMark {
  const kind = attention.byRound.get(round.turnId);
  return kind ? attentionGlyphState(kind) : turnGlyphState(round.status);
}

function sessionMark(
  meta: AgentTaskMeta,
  attention: AppStatusInputs["attention"],
): StatusMark {
  const kind = attention.byTask.get(meta.task.taskId);
  return kind ? attentionGlyphState(kind) : taskGlyphState(meta.task);
}

/** Where an attention item would be listed, were it recent enough. */
function listedIdOf(item: AttentionItem): string {
  return item.target.kind === "document"
    ? `prompts:${item.turnId}`
    : `sessions:${item.taskId}`;
}

/**
 * The sidebar's "needs attention" card, for what the recency cut leaves
 * out: an unseen result or an ask on a fourth session still lights the
 * dot, so the menu must still have a row for it. Uncapped — every item
 * that lights the dot has a row, and looking at one clears it.
 */
function attentionSection(
  { attention, t }: AppStatusInputs,
  listed: AppStatusSection[],
  jumper: Jumper,
): AppStatusSection {
  const listedIds = new Set(listed.flatMap((s) => s.entries.map((e) => e.id)));
  const leftOut = attention.items.filter(
    (item) => !listedIds.has(listedIdOf(item)),
  );
  return {
    id: "attention",
    title: t("needsAttention"),
    entries: leftOut.map((item) => ({
      id: `attention:${item.taskId}:${item.turnId}`,
      label: clip(
        item.target.kind === "document"
          ? getFileName(item.target.id)
          : (item.task?.title ?? item.taskId),
      ),
      detail: deriveProjectName(item.workspaceKey),
      mark: attentionGlyphState(item.kind),
      activate: () =>
        item.target.kind === "document" && item.turnId
          ? jumpToRound(jumper, {
              taskId: item.taskId,
              turnId: item.turnId,
              documentPath: item.target.id,
            })
          : jumpToTask(jumper, item.taskId, { turnId: item.turnId }),
    })),
  };
}

/** The three recency sections in the sidebar's order, the attention card
 *  ahead of them when it has rows, empty ones left out. */
function sections(inputs: AppStatusInputs, jumper: Jumper): AppStatusSection[] {
  const { tabs } = jumper;
  const { rounds, sessions, documents, attention, t } = inputs;
  const liveDocuments = new Set(
    rounds.filter(isLiveRound).map((round) => round.documentPath),
  );
  const all: AppStatusSection[] = [
    {
      id: "prompts",
      title: t("promptRounds"),
      entries: rounds.filter(isShownRound).slice(0, APP_STATUS_ROWS).map((round) => ({
        id: `prompts:${round.turnId}`,
        label: clip(round.prompt || getFileName(round.documentPath)),
        // A completed round names where its result is: a relative time
        // would sit stale in a menu that only redraws on change.
        detail: describePromptRound(round) ?? getFileName(round.documentPath),
        mark: roundMark(round, attention),
        activate: () => jumpToRound(jumper, round),
      })),
    },
    {
      id: "documents",
      title: t("recentDocuments"),
      entries: documents.map((document) => ({
        id: `documents:${document.path}`,
        label: clip(getFileName(document.path)),
        detail: deriveProjectName(document.workspacePath),
        mark: liveDocuments.has(document.path) ? "running" : "document",
        activate: () => tabs.open(document.path, { intent: "replace" }),
      })),
    },
    {
      id: "sessions",
      title: t("agentSessions"),
      entries: sessions.map((meta) => ({
        id: `sessions:${meta.task.taskId}`,
        label: clip(meta.task.title),
        // A settled session names its project — the sidebar's "time ago"
        // would sit stale here.
        detail:
          describeTaskMeta(meta) ?? deriveProjectName(meta.task.workspacePath),
        mark: sessionMark(meta, attention),
        activate: () => tabs.openAgent(meta.task.taskId),
      })),
    },
  ];
  return [attentionSection(inputs, all, jumper), ...all].filter(
    (section) => section.entries.length > 0,
  );
}

function actions({ host, t }: AppStatusInputs): AppStatusAction[] {
  const list: AppStatusAction[] = [
    {
      id: "open-workspace",
      label: t("openProject"),
      activate: host.openWorkspace,
    },
  ];
  if (host.scratchpads !== null && host.tabs !== null) {
    const { scratchpads } = host;
    list.push({
      id: "new-scratchpad",
      label: t("newScratchpad"),
      activate: () => scratchpads.createAndOpen(),
    });
  }
  list.push({
    id: "settings",
    label: t("settings"),
    activate: host.openSettings,
  });
  return list;
}

/** Pure, for tests: the status as a function of what the sidebar shows. */
export function deriveAppStatus(inputs: AppStatusInputs): AppStatus {
  const { host, attention } = inputs;
  // No tabs (welcome), no rows — and no dot, which would point at nothing.
  const overall = host.tabs ? attention.overall : null;
  return {
    attention: overall && attentionGlyphState(overall),
    sections: host.tabs
      ? sections(inputs, {
          tabs: host.tabs,
          promptWidgets: host.promptWidgets,
          promptRounds: host.promptRounds,
        })
      : [],
    actions: actions(inputs),
  };
}

/**
 * Mount once per shell (the workspace, the welcome screen): keeps the
 * platform told the current status. Publishing is cheap — the adapter
 * ignores a value that draws the same — so this republishes on any change.
 */
export function usePublishAppStatus(host: {
  /** The focused workspace; null on welcome. */
  workspacePath: string | null;
  tabs: AppStatusTabs | null;
  openSettings: () => void;
}): void {
  const core = useCore();
  const scratchpads =
    useWorkspaceModule(host.workspacePath, "scratchpads") ?? null;
  const { t } = useTranslation();
  const attention = useAttention();
  const rounds = usePromptRounds(MAX_PROMPT_ROUNDS);
  const sessions = useAgentSessionList(APP_STATUS_ROWS);
  const documents = useRecentDocuments(APP_STATUS_ROWS);
  const openWorkspace = useOpenProjectFromPicker();
  const { tabs, openSettings } = host;
  useEffect(() => {
    core.use("platform").ui.publishAppStatus(
      deriveAppStatus({
        host: {
          scratchpads,
          tabs,
          promptWidgets: core.promptWidgets,
          promptRounds: core.promptRounds,
          openSettings,
          openWorkspace,
        },
        rounds,
        sessions,
        documents,
        attention,
        t,
      }),
    );
  }, [
    core,
    scratchpads,
    tabs,
    openSettings,
    openWorkspace,
    rounds,
    sessions,
    documents,
    attention,
    t,
  ]);
}
