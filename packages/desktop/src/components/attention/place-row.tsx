/**
 * A place in the Everything view (utils/places.ts): a document or a
 * session, what kind of thing it is, its project and where it sits, and
 * under it a short thread — the prompts sent from a document, a session's
 * last turn. What needs the user, what is running and what is new show on
 * that thread: the place lifts into a card (warm when it waits on the
 * user), and the line becomes the ask, the step or the reply.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Core } from "@notefig/core";
import { useCore } from "@notefig/core/react";
import { ContextMenu, ContextMenuTrigger } from "@notefig/ui/context-menu";
import { OpenInNewTabContextMenu } from "@notefig/ui/open-in-new-tab-item";
import { openIntentOf, type OpenIntent } from "@notefig/ui/open-intent";
import { cn } from "@notefig/ui/utils";
import { PermissionChips } from "@notefig/widgets";
import { jumpToRound, jumpToTask } from "@/components/agent/jump-to-task";
import { SessionRowMenu } from "@/components/agent/sessions-panel";
import { SessionGlyph } from "@/components/agent/session-glyph";
import {
  StatusGlyph,
  type StatusGlyphState,
} from "@/components/agent/status-glyph";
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

/** Where a thread line opens: what needs the user on it, where it is
 *  answered or read; else its own prompt, at its widget, or its session at
 *  that turn. */
function openLine(
  core: Core,
  place: Place,
  line: PlaceLine,
  intent: OpenIntent,
) {
  if (line.item) return jumpToItem(core, line.item, intent);
  if (!line.turn) return openPlace(core, place, intent);
  if (place.kind === "document") {
    return jumpToRound(
      core,
      { ...line.turn, documentPath: place.path },
      { intent },
    );
  }
  jumpToTask(core, line.turn.taskId, { turnId: line.turn.turnId, intent });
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

/** Two surfaces: what waits on the user is a card, as its notification
 *  is (attention-item.tsx); everything else sits on the list. */
const PLACE_CLASS = {
  card: "border-border/70 bg-muted/40",
  row: "border-transparent",
};

/** The place's head and each thread line are targets of their own: each
 *  lights alone under the pointer and opens what it is. */
/**
 * The thread's rule: a hairline down the glyph column, from the place's
 * mark through each line's glyph, stopping 5px short of each. Drawn per
 * target, from below its glyph to the next one's. In rem, as the slots
 * are: the column's centre is the target's padding (0.25rem) plus half the
 * 0.875rem slot; a glyph row is 1rem under 0.125rem padding, targets
 * 0.125rem apart; the mark is 0.875rem tall, a line's dot 0.375rem.
 */
function Rule({ from }: { from: "mark" | "glyph" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute start-[calc(0.6875rem-0.5px)] w-px bg-border",
        "-bottom-[calc(0.5625rem-5px)]",
        from === "mark"
          ? "top-[calc(1.0625rem+6px)]"
          : "top-[calc(0.8125rem+5px)]",
      )}
    />
  );
}

const TARGET_CLASS =
  "cursor-pointer rounded-md px-1 transition-colors hover:bg-accent/50";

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
  const { t } = useTranslation();
  // Ticks the whole card while it runs: its clock, and the step its thread
  // reads off the transcript.
  const now = useNow(place.state === "live");
  const open = (intent: OpenIntent) => openPlace(core, place, intent);
  // Lines with nothing to say (a turn whose transcript isn't loaded) are
  // left out, and so is the thread when none has.
  const lines = place.lines.flatMap((line) => {
    const text = lineText(line, core.agentStore, t);
    return text ? [{ line, ...text }] : [];
  });
  return (
    <div
      {...trigger}
      data-place={place.kind}
      data-place-state={place.state}
      data-flip-key={place.key}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-lg border p-1 text-start text-[0.71875rem]",
        ARRIVE_CLASS,
        PLACE_CLASS[place.state === "needs-you" ? "card" : "row"],
      )}
    >
      <div
        role="button"
        tabIndex={0}
        aria-current={active ? "true" : undefined}
        onClick={(event) => open(openIntentOf(event))}
        onKeyDown={(event) => {
          if (event.key === "Enter") open("replace");
        }}
        className={cn(
          "relative flex flex-col gap-1 py-0.5",
          TARGET_CLASS,
          active && "bg-accent",
        )}
      >
        <PlaceHeading place={place} now={now} />
        <PlaceWhere place={place} />
        {lines.length > 0 && <Rule from="mark" />}
      </div>
      {lines.map(({ line, text, mono }, index) => (
        <ThreadLine
          key={line.key}
          place={place}
          line={line}
          text={text}
          mono={mono}
          last={index === lines.length - 1}
        />
      ))}
    </div>
  );
}

/** Its mark, its name, and how long it has waited or run, or how long ago. */
function PlaceHeading({ place, now }: { place: Place; now: number }) {
  const { t } = useTranslation();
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

/** What it is: a file's icon, a scratchpad's, a session's mark. How it
 *  stands is its thread's to say. */
function PlaceGlyph({ place }: { place: Place }) {
  if (place.kind === "session") {
    return <SessionGlyph state="done" session={place.meta.task} />;
  }
  return place.isScratchpad ? (
    <ScratchpadIcon className="size-3" />
  ) : (
    <FileTypeIcon path={place.path} className="size-3.5" />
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

/** Every line's glyph is the sidebar's status vocabulary (status-glyph.tsx):
 *  a ring for what is settled, a dot for what is news or asks, the orb for
 *  what runs. */
const LINE_GLYPHS: Record<PlaceLine["glyph"], StatusGlyphState> = {
  running: "running",
  done: "done",
  said: "done",
  failed: "error",
  new: "attention-bau",
  approval: "attention-error",
  question: "attention-error",
  "sign-in": "auth",
};

/** What a line says from the transcript: the step a running turn is on,
 *  what an item left, or a settled turn's last words. */
function transcriptText(line: PlaceLine, store: Store, t: Translate) {
  if (line.glyph === "running")
    return line.turn && currentStep(store, line.turn);
  if (line.item) return itemOutcome(line.item, store, t);
  return line.turn && lastSaid(turnEntries(store, line.turn));
}

/** A line's text, and whether it is code: a running turn's step, read off
 *  the transcript, and what an approval would run. */
function lineText(
  line: PlaceLine,
  store: Store,
  t: Translate,
): { text: string; mono: boolean } | null {
  if (line.glyph === "sign-in")
    return { text: t("agentNeedsSignIn"), mono: false };
  const step =
    line.glyph === "running" ? transcriptText(line, store, t) : undefined;
  if (step) return { text: step, mono: true };
  // What an approval would run reads as it is; prose loses its Markdown.
  if (line.glyph === "approval" && line.text)
    return { text: line.text, mono: true };
  const text = line.text
    ? previewLine(line.text)
    : transcriptText(line, store, t);
  return text ? { text, mono: false } : null;
}

/** Lines that are news, or waiting on the user, read in the text colour. */
const LOUD: ReadonlySet<PlaceLine["glyph"]> = new Set([
  "running",
  "new",
  "approval",
  "question",
  "sign-in",
]);

/** A line opens its own prompt or turn. */
function ThreadLine({
  place,
  line,
  text,
  mono,
  last,
}: {
  place: Place;
  line: PlaceLine;
  text: string;
  mono: boolean;
  /** The thread's last: no rule under it. */
  last: boolean;
}) {
  const core = useCore();
  const open = (intent: OpenIntent) => openLine(core, place, line, intent);
  return (
    <span
      data-place-line={line.glyph}
      className="relative flex min-w-0 flex-col gap-1"
    >
      {!last && <Rule from="glyph" />}
      <span
        role="button"
        tabIndex={0}
        onClick={(event) => {
          open(openIntentOf(event));
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") open("replace");
        }}
        className={cn(
          "flex min-w-0 items-start gap-2 py-0.5 text-[0.6875rem] leading-4",
          TARGET_CLASS,
        )}
      >
        <span className={GLYPH_SLOT_CLASS}>
          <StatusGlyph state={LINE_GLYPHS[line.glyph]} />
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
    <span className="ms-[1.625rem] pb-1">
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
