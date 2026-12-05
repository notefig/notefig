/**
 * A place in the Everything view (utils/places.ts): a document or a
 * session, what kind of thing it is, its project and where it sits, and
 * under it a short thread — the prompts sent from a document, a session's
 * last turn. What needs the user, what is running and what is new show on
 * that thread: the place lifts into a card (warm when it waits on the
 * user), and the line becomes the ask, the step or the reply.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, CornerDownRight, Lock, X } from "lucide-react";
import type { Core } from "@notefig/core";
import { useCore } from "@notefig/core/react";
import { ContextMenu, ContextMenuTrigger } from "@notefig/ui/context-menu";
import { IconSwap } from "@notefig/ui/icon-swap";
import { OpenInNewTabContextMenu } from "@notefig/ui/open-in-new-tab-item";
import { openIntentOf, type OpenIntent } from "@notefig/ui/open-intent";
import { cn } from "@notefig/ui/utils";
import { PermissionChips } from "@notefig/widgets";
import { jumpToRound } from "@/components/agent/jump-to-task";
import { SessionRowMenu } from "@/components/agent/sessions-panel";
import { SessionGlyph } from "@/components/agent/session-glyph";
import { StatusGlyph, taskGlyphState } from "@/components/agent/status-glyph";
import { FileTypeIcon } from "@/components/editor/file-type-icon";
import { RevealInFolderMenuItem } from "@/components/editor/reveal-in-folder";
import { ScratchpadIcon } from "@/components/editor/scratchpad-icon";
import { describeTaskMeta } from "@/modules/agents/react";
import { agentTabId } from "@/modules/tabs";
import { formatTimeAgoShort, previewLine } from "@/utils/format";
import { getDirectoryPath, getFileName } from "@/utils/fs";
import { relativeTreePath, workspaceKey } from "@/utils/path";
import type { Place, PlaceLine } from "@/utils/places";
import {
  itemOutcome,
  jumpToItem,
  lastSaid,
  ProjectTag,
} from "./attention-item";
import { ARRIVE_CLASS } from "./attention-sections";

type Store = Pick<Core["agentStore"], "entriesForTask">;

/** "0:38", "4:12", "1:05:00". */
function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** Now, ticking once a second while `live`: a running place's clock and
 *  step. Settled places don't tick. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  return live ? now : Date.now();
}

function turnEntries(store: Store, turn: NonNullable<PlaceLine["turn"]>) {
  return store
    .entriesForTask(turn.taskId)
    .filter((entry) => entry.turnId === turn.turnId);
}

/** The turn's newest tool call, as the agent titled it ("Edit attention.ts"). */
function currentStep(store: Store, turn: NonNullable<PlaceLine["turn"]>) {
  return (
    turnEntries(store, turn)
      .filter((entry) => entry.type === "tool_call")
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .at(-1)?.toolCall?.title ?? undefined
  );
}

/** Where a place opens: what needs the user or is new on it, where it is
 *  answered or read; a document's running prompt, at its widget; else the
 *  document or the session itself. */
function openPlace(core: Core, place: Place, intent: OpenIntent) {
  const item = place.lines.find((line) => line.item)?.item;
  if (item) return jumpToItem(core, item, intent);
  if (place.kind === "session") {
    return core.tabs.openAgent(place.meta.task.taskId, { intent });
  }
  const live = place.lines.find((line) => line.glyph === "running")?.turn;
  if (live) {
    return jumpToRound(core, { ...live, documentPath: place.path }, { intent });
  }
  core.tabs.open(place.path, { intent });
}

/** The folder a file sits in, from its project's root; empty at the root. */
function folderIn(workspacePath: string, path: string): string {
  const relative = relativeTreePath(workspacePath, path);
  if (!relative) return "";
  return getDirectoryPath(relative).replace(/^\/+/, "");
}

/** One line of text tall, so the glyph centres on the row's first line. */
const GLYPH_SLOT_CLASS =
  "flex h-4 w-3.5 shrink-0 items-center justify-center text-muted-foreground";

const PLACE_CLASS: Record<Place["state"], string> = {
  "needs-you": "bg-card ring-1 ring-warning/35 shadow-sm",
  live: "bg-card ring-1 ring-border/80 shadow-sm",
  new: "bg-card ring-1 ring-border/80 shadow-sm",
  quiet: "hover:bg-accent/50",
};

export function PlaceRow({
  place,
  active,
}: {
  place: Place;
  /** Its tab is the one in front. */
  active: boolean;
}) {
  const { tabs } = useCore();
  const { t } = useTranslation();
  if (place.kind === "session") {
    const { task } = place.meta;
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <PlaceCard place={place} active={active} />
        </ContextMenuTrigger>
        <SessionRowMenu
          task={task}
          onOpenInNewTab={() =>
            tabs.openAgent(task.taskId, { intent: "new-tab" })
          }
        />
      </ContextMenu>
    );
  }
  return (
    <OpenInNewTabContextMenu
      label={t("openInNewTab")}
      onOpenInNewTab={() => tabs.open(place.path, { intent: "new-tab" })}
      items={<RevealInFolderMenuItem path={place.path} />}
    >
      <PlaceCard place={place} active={active} />
    </OpenInNewTabContextMenu>
  );
}

/** The place itself: what it is, where, and its thread. A context-menu
 *  trigger's own handlers (asChild) come through `trigger`. */
function PlaceCard({
  place,
  active,
  ...trigger
}: {
  place: Place;
  active: boolean;
}) {
  const core = useCore();
  const open = (intent: OpenIntent) => openPlace(core, place, intent);
  return (
    <div
      {...trigger}
      role="button"
      tabIndex={0}
      data-place={place.kind}
      data-place-state={place.state}
      aria-current={active ? "true" : undefined}
      onClick={(event) => open(openIntentOf(event))}
      onKeyDown={(event) => {
        // Enter on a chip inside is the chip's.
        if (event.key === "Enter" && event.target === event.currentTarget)
          open("replace");
      }}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1 rounded-lg px-2 py-1.5 text-start text-[0.71875rem] transition-colors",
        ARRIVE_CLASS,
        PLACE_CLASS[place.state],
        active && place.state === "quiet" && "bg-accent",
      )}
    >
      <PlaceHeading place={place} />
      <PlaceWhere place={place} />
      <Thread place={place} />
    </div>
  );
}

/** Its mark, its name, and how long it has waited or run, or how long ago. */
function PlaceHeading({ place }: { place: Place }) {
  const { t } = useTranslation();
  const now = useNow(place.state === "live");
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className={GLYPH_SLOT_CLASS}>
        <PlaceGlyph place={place} />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          place.state !== "quiet" && "font-medium",
        )}
        title={place.kind === "document" ? place.path : undefined}
      >
        {placeName(place, t)}
      </span>
      <PlaceMeta place={place} now={now} />
    </span>
  );
}

/** Its project, then what places it within. */
function PlaceWhere({ place }: { place: Place }) {
  const { t } = useTranslation();
  const where = placeWhere(place, t);
  return (
    <span className="ms-[1.375rem] flex min-w-0 items-center gap-1.5 text-[0.65625rem] text-muted-foreground">
      <ProjectTag workspaceKey={workspaceKey(place.workspacePath)} />
      {where && (
        <span className="min-w-0 truncate text-muted-foreground/60">
          · {where}
        </span>
      )}
    </span>
  );
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

function placeName(place: Place, t: Translate): string {
  if (place.kind === "document") return getFileName(place.path);
  return place.meta.task.title.trim() || t("attentionUntitled");
}

/** What places it, after its project: a file's folder, a session's state
 *  or how many prompts it has had. */
function placeWhere(place: Place, t: Translate): string | null {
  if (place.kind === "document") {
    return place.isScratchpad
      ? null
      : folderIn(place.workspacePath, place.path);
  }
  const { meta } = place;
  return (
    describeTaskMeta(meta) ??
    (meta.task.promptCount
      ? t("everythingPrompts", { count: meta.task.promptCount })
      : null)
  );
}

/** What kind of thing it is: a file's icon, a scratchpad's, a session's
 *  mark — or the running glyph while something runs in it. */
function PlaceGlyph({ place }: { place: Place }) {
  if (place.kind === "session") {
    const { task } = place.meta;
    return <SessionGlyph state={taskGlyphState(task)} session={task} />;
  }
  const live = place.state === "live";
  return (
    <IconSwap swapKey={live ? "running" : "file"}>
      {live ? (
        <StatusGlyph state="running" />
      ) : place.isScratchpad ? (
        <ScratchpadIcon className="size-3" />
      ) : (
        <FileTypeIcon path={place.path} className="size-3.5" />
      )}
    </IconSwap>
  );
}

/** How long it has waited, how long it has run, or how long ago. */
function PlaceMeta({ place, now }: { place: Place; now: number }) {
  const [text, tone] =
    place.waitingSince !== undefined
      ? [formatTimeAgoShort(place.waitingSince), "text-warning"]
      : place.runningSince !== undefined
        ? [formatElapsed(now - place.runningSince), "text-muted-foreground"]
        : [formatTimeAgoShort(place.at), "text-muted-foreground/80"];
  return (
    <span className={cn("shrink-0 tabular-nums text-[0.65625rem]", tone)}>
      {text}
    </span>
  );
}

function Thread({ place }: { place: Place }) {
  const lines = place.lines;
  if (lines.length === 0) return null;
  return (
    <span
      className={cn(
        "ms-[0.6875rem] mt-0.5 flex flex-col gap-1 border-s ps-3",
        place.state === "needs-you" ? "border-warning/30" : "border-border",
      )}
    >
      {lines.map((line) => (
        <ThreadLine key={line.key} line={line} />
      ))}
    </span>
  );
}

const LINE_GLYPHS: Record<PlaceLine["glyph"], ReactNode> = {
  running: <StatusGlyph state="running" className="size-2.5" />,
  done: (
    <Check className="size-2.5 text-muted-foreground/70" strokeWidth={2.5} />
  ),
  failed: <X className="size-2.5 text-warning" strokeWidth={2.5} />,
  new: <span className="size-1.5 rounded-full bg-success" />,
  said: <CornerDownRight className="size-2.5 text-muted-foreground/50" />,
  approval: <Lock className="size-2.5 text-warning" strokeWidth={2.25} />,
  "sign-in": <Lock className="size-2.5 text-warning" strokeWidth={2.25} />,
  question: (
    <span className="text-[0.625rem] font-bold leading-none text-warning">
      ?
    </span>
  ),
};

/** What a line says from the transcript: the step a running turn is on,
 *  what an item left, or a settled turn's last words. */
function transcriptText(line: PlaceLine, store: Store, t: Translate) {
  if (line.glyph === "running")
    return line.turn && currentStep(store, line.turn);
  if (line.item) return itemOutcome(line.item, store, t) || undefined;
  return line.turn && lastSaid(turnEntries(store, line.turn));
}

/** Lines that are news, or waiting on the user, read in the text colour. */
const LOUD: ReadonlySet<PlaceLine["glyph"]> = new Set([
  "running",
  "new",
  "approval",
  "question",
  "sign-in",
]);

function ThreadLine({ line }: { line: PlaceLine }) {
  const core = useCore();
  const { t } = useTranslation();
  // A running turn's step, read off the transcript, is code: it goes in
  // mono, as does what an approval would run.
  const step =
    line.glyph === "running"
      ? transcriptText(line, core.agentStore, t)
      : undefined;
  const text =
    line.glyph === "sign-in"
      ? t("agentNeedsSignIn")
      : (step ??
        (line.text
          ? previewLine(line.text)
          : transcriptText(line, core.agentStore, t)));
  if (!text) return null;
  const mono = line.glyph === "approval" || step !== undefined;
  return (
    <span data-place-line={line.glyph} className="flex min-w-0 flex-col gap-1">
      <span className="flex min-w-0 items-start gap-1.5 text-[0.6875rem] leading-snug">
        <span className="flex h-[1.1em] w-2.5 shrink-0 items-center justify-center">
          {LINE_GLYPHS[line.glyph]}
        </span>
        <span
          title={text}
          className={cn(
            "min-w-0 flex-1",
            mono ? "truncate font-mono text-[0.65rem]" : "line-clamp-2",
            LOUD.has(line.glyph)
              ? "text-foreground/90"
              : "text-muted-foreground",
          )}
        >
          {text}
        </span>
      </span>
      {line.permission && line.item && (
        <LineApproval taskId={line.item.taskId} permission={line.permission} />
      )}
    </span>
  );
}

/** An approval's options, answered on its line. */
function LineApproval({
  taskId,
  permission,
}: {
  taskId: string;
  permission: NonNullable<PlaceLine["permission"]>;
}) {
  const { agents } = useCore();
  return (
    <span className="ms-4">
      <PermissionChips
        request={permission}
        className="min-w-0 max-w-full px-1.5 text-[0.6875rem]"
        onAnswer={(optionId) =>
          agents.task(taskId).respondPermission(permission.id, {
            outcome: { outcome: "selected", optionId },
          })
        }
      />
    </span>
  );
}

/** Is a place's tab the one in front? */
export function isActivePlace(
  place: Place,
  activeTabId: string | null,
): boolean {
  return place.kind === "document"
    ? place.path === activeTabId
    : agentTabId(place.meta.task.taskId) === activeTabId;
}
