/**
 * Dev-only attention catalog (route: /__harness/attention).
 *
 * Every widget the attention model can put in front of the user, rendered
 * by the real components from realistic made-up items, at the sidebar's
 * narrowest, default and widest sizes: the Everything view (the day, then
 * the places, utils/places.ts) in the states it is usually in, and the
 * notification each item becomes at the foot of the sidebar. For iterating on how they look; clicks do nothing
 * here, so nothing navigates away.
 */
import { useState, type ReactNode } from "react";
import { cn } from "@notefig/ui/utils";
import type {
  AgentPermissionRequestRow,
  AgentTaskMeta,
  AgentTaskRow,
} from "@/modules/agents/react";
import type { PromptRound } from "@/modules/prompt-rounds";
import type { RecentDocument } from "@/modules/recent-documents";
import type { AttentionItem } from "@/utils/attention";
import type { HarnessLimits, UsagePoint } from "@/modules/usage";
import { deriveGlances, type Glance } from "@/utils/glances";
import { derivePlaces, type Place } from "@/utils/places";
import {
  AllCaughtUp,
  SectionTitle,
} from "@/components/attention/attention-sections";
import { AttentionNoticeView } from "@/components/attention/attention-notice";
import { DayHeaderView, startOfDay } from "@/components/attention/day-header";
import { PlaceRow } from "@/components/attention/place-row";

const NOW = Date.now();
const MIN = 60_000;

/** The sidebar's sizes (use-sidebar-resize): the rail takes 2rem of each. */
const WIDTHS = [
  { label: "Default and narrowest · 15rem", rem: 15 },
  { label: "Wider · 20rem", rem: 20 },
  { label: "Widest · 26rem", rem: 26 },
];

function task(
  taskId: string,
  title: string,
  workspacePath: string,
  extra: Partial<AgentTaskRow> = {},
): AgentTaskRow {
  return {
    taskId,
    title,
    workspacePath,
    status: "idle",
    harnessId: "claude-code",
    sessionId: `sess_${taskId}`,
    colorSlot: taskId.length % 6,
    shapeSlot: taskId.charCodeAt(taskId.length - 1) % 4,
    createdAt: NOW - 3_600_000,
    updatedAt: NOW - MIN,
    ...extra,
  };
}

function permission(
  taskId: string,
  title: string,
  kinds: ("allow_once" | "allow_always" | "reject_once")[] = [
    "allow_once",
    "allow_always",
    "reject_once",
  ],
): AgentPermissionRequestRow {
  const names = {
    allow_once: "Allow",
    allow_always: "Always allow",
    reject_once: "Reject",
  };
  return {
    id: `${taskId}_perm_1`,
    taskId,
    sessionId: `sess_${taskId}`,
    title,
    status: "pending",
    requestedAt: Date.now(),
    options: kinds.map((kind) => ({ optionId: kind, name: names[kind], kind })),
  };
}

function sessionItem(
  row: AgentTaskRow,
  minutesAgo: number,
  extra: Partial<AttentionItem>,
): AttentionItem {
  return {
    target: { kind: "task", id: row.taskId },
    kind: "bau",
    taskId: row.taskId,
    turnId: `turn_${row.taskId}`,
    since: NOW - minutesAgo * MIN,
    workspaceKey: row.workspacePath,
    task: row,
    ...extra,
  };
}

function roundItem(
  workspace: string,
  document: string,
  minutesAgo: number,
  extra: Partial<AttentionItem>,
): AttentionItem {
  return {
    target: { kind: "document", id: `${workspace}/${document}` },
    kind: "bau",
    taskId: `task_${document}`,
    turnId: `turn_${document}_${minutesAgo}`,
    since: NOW - minutesAgo * MIN,
    workspaceKey: workspace,
    ...extra,
  };
}

// The texts below are real: Claude Code's own output (`claude -p`) on these
// tasks in this repo — the session titles it chose, the commands and edits
// it asked to run, the question it asked, and its replies. Only the
// failures and the gone session are the app's own words. Previews are
// plain text, as previewLine leaves a reply's markdown.
const NOTEFIG = "/Users/parsa/Documents/notefig";
const WEB = "/Users/parsa/Code/web";
const HANDBOOK = "/Users/parsa/Documents/staff-handbook";

const rename = task(
  "t_rename",
  "Rename formatTimeAgoShort to formatShortAge",
  NOTEFIG,
  {
    status: "running",
  },
);
const login = task("t_login", "Fix web app login redirect loop", WEB, {
  harnessId: "devin",
  authRequired: true,
});

/** Asks: what Needs you holds. */
const ASKS: { label: string; item: AttentionItem }[] = [
  {
    label: "Approval · shell command",
    item: sessionItem(rename, 1, {
      kind: "error",
      ask: "permission",
      permission: permission(
        rename.taskId,
        `git grep -l "formatTimeAgoShort" | xargs sed -i '' 's/formatTimeAgoShort/formatShortAge/g' && git grep -n "formatShortAge" | wc -l`,
      ),
    }),
  },
  {
    label: "Approval · long command",
    item: sessionItem(rename, 2, {
      kind: "error",
      ask: "permission",
      permission: permission(
        rename.taskId,
        `git grep -l "formatTimeAgoShort" | xargs sed -i '' 's/formatTimeAgoShort/formatShortAge/g' && git grep -n "formatTimeAgoShort"; git grep -n "formatShortAge" | wc -l; cd packages/desktop && npx tsc --noEmit -p . 2>&1 | tail -5`,
      ),
    }),
  },
  {
    label: "Approval · edit",
    item: sessionItem(rename, 3, {
      kind: "error",
      ask: "permission",
      permission: permission(
        rename.taskId,
        "Edit packages/desktop/src/utils/format.ts",
      ),
    }),
  },
  {
    label: "Sign-in",
    item: sessionItem(login, 4, { kind: "error", ask: "auth" }),
  },
  {
    label: "Question",
    item: roundItem(NOTEFIG, "release/next.md", 3, {
      kind: "error",
      ask: "question",
      question:
        "Which branch should the desktop release notes be written against?",
      prompt: "Target branch for desktop release notes",
    }),
  },
];

const tests = task("t_tests", "Attention utils unit test run", NOTEFIG);
const explain = task("t_explain", "What seen.ts does and why", NOTEFIG);
const renamed = task(
  "t_renamed",
  "Rename formatTimeAgoShort to formatShortAge",
  NOTEFIG,
);
const failed = task("t_failed", "Fix web app login redirect loop", WEB);
const gone = task("t_gone", "Customer interview themes summary", HANDBOOK, {
  status: "unavailable",
});
const untitled = task("t_untitled", "", HANDBOOK);

/** Finished and failed turns: what New holds. */
const NEWS: { label: string; item: AttentionItem }[] = [
  {
    label: "Finished session · several turns",
    item: sessionItem(tests, 6, {
      turns: 2,
      preview:
        "They pass: all 17 tests in src/utils/__tests__/attention.test.ts passed when I ran it with Vitest.",
    }),
  },
  {
    label: "Finished session · reply only",
    item: sessionItem(explain, 9, {
      preview:
        'seen.ts keeps a saved record of when you last looked at each "target".',
    }),
  },
  {
    label: "Finished session · couldn't do it",
    item: sessionItem(renamed, 14, {
      preview:
        "I couldn't make the rename because this session doesn't have permission to write files.",
    }),
  },
  {
    label: "Finished prompt · changed its document",
    item: roundItem(NOTEFIG, "notes/attention.md", 31, {
      prompt: "What seen.ts does and why",
      touchedFiles: 1,
      preview:
        "It exists for the attention logic in utils/attention.ts, which flags something as needing you when it finished after you last looked.",
    }),
  },
  {
    label: "Failed session",
    item: sessionItem(failed, 12, { kind: "error" }),
  },
  {
    label: "Session gone",
    item: sessionItem(gone, 95, { kind: "error" }),
  },
  {
    label: "Untitled session",
    item: sessionItem(untitled, 41, {
      preview: "Hi! What would you like to work on?",
    }),
  },
];

function meta(row: AgentTaskRow): AgentTaskMeta {
  return {
    task: row,
    queuedCount: 0,
    isRunning: row.status === "running",
    needsAuth: row.authRequired === true,
    isError: row.status === "error",
    isUnavailable: row.status === "unavailable",
  };
}

function recent(
  path: string,
  workspacePath: string,
  minutesAgo: number,
): RecentDocument {
  return {
    path: `${workspacePath}/${path}`,
    workspacePath,
    lastOpenedAt: NOW - minutesAgo * MIN,
    isScratchpad: path.startsWith(".notefig/scratchpads/"),
  };
}

function round(
  workspacePath: string,
  document: string,
  prompt: string,
  minutesAgo: number,
  status: PromptRound["status"] = "completed",
): PromptRound {
  return {
    turnId: `turn_${document}_${minutesAgo}`,
    taskId: `task_${document}`,
    workspacePath,
    documentPath: `${workspacePath}/${document}`,
    prompt,
    status,
    startedAt: NOW - minutesAgo * MIN,
  };
}

/** The round a widget item is about, so the item lands on its line. */
function roundOf(item: AttentionItem, prompt: string): PromptRound {
  return {
    turnId: item.turnId ?? "",
    taskId: item.taskId,
    workspacePath: item.workspaceKey,
    documentPath: item.target.id,
    prompt,
    status: "completed",
    startedAt: item.since - MIN,
  };
}

const at = (minutesAgo: number, extra: Partial<AgentTaskRow> = {}) => ({
  updatedAt: NOW - minutesAgo * MIN,
  ...extra,
});

/** The places the everyday scenes share: two documents with prompts, a
 *  file, a scratchpad, and sessions from today and before. */
const DOCUMENTS = [
  recent("notes/attention.md", NOTEFIG, 20),
  recent("release/next.md", NOTEFIG, 40),
  recent("packages/desktop/src/utils/attention.ts", NOTEFIG, 120),
  recent(".notefig/scratchpads/sprightly-willow.md", HANDBOOK, 60 * 26),
];
const ROUNDS = [
  round(NOTEFIG, "notes/attention.md", "What seen.ts does and why", 25),
  round(NOTEFIG, "release/next.md", "Summarize what changed since 0.0.147", 50),
];
const SESSIONS = [
  { ...renamed, ...at(12) },
  { ...tests, ...at(60) },
  { ...gone, ...at(60 * 30) },
];

function scene({
  documents = DOCUMENTS,
  rounds = ROUNDS,
  sessions = SESSIONS,
  running = [],
  items = [],
}: {
  documents?: RecentDocument[];
  rounds?: PromptRound[];
  sessions?: AgentTaskRow[];
  running?: { taskId: string; turnId: string; startedAt: number }[];
  items?: AttentionItem[];
}) {
  return derivePlaces({
    documents,
    rounds,
    sessions: sessions.map(meta),
    runningTurns: running,
    items,
    seen: new Map(),
    startOfToday: startOfDay(NOW),
    limit: 16,
  });
}

const asking = ASKS[2].item;
const question = ASKS[4].item;
const questionRound = roundOf(question, "Draft the desktop release notes");
const runningRound = round(
  NOTEFIG,
  "notes/attention.md",
  "Explain how seen.ts is read",
  1,
  "running",
);

const SCENES: { label: string; places: ReturnType<typeof scene> }[] = [
  { label: "Nothing running, nothing new", places: scene({}) },
  {
    label: "One prompt needs approval",
    places: scene({
      sessions: [{ ...rename, ...at(2) }, ...SESSIONS.slice(1)],
      items: [asking],
    }),
  },
  {
    label: "A prompt in a document asks a question",
    places: scene({ rounds: [...ROUNDS, questionRound], items: [question] }),
  },
  {
    label: "The rare busy moment",
    places: scene({
      rounds: [...ROUNDS, questionRound, runningRound],
      sessions: [
        { ...rename, ...at(2) },
        { ...failed, ...at(6) },
        { ...tests, ...at(1) },
        gone,
      ],
      running: [
        {
          taskId: runningRound.taskId,
          turnId: runningRound.turnId,
          startedAt: runningRound.startedAt,
        },
      ],
      items: [asking, question, NEWS[4].item, NEWS[0].item],
    }),
  },
];

/** A day's prompts, hour by hour, up to now. */
const HOURS = [
  0, 0, 0, 0, 0, 0, 2, 4, 9, 14, 20, 17, 6, 8, 15, 22, 18, 11, 7, 4, 0, 0, 0, 0,
].map((turns, hour) => (hour <= new Date(NOW).getHours() ? turns : 0));

/** The last seven days, today last: prompts, tokens and spend. */
const WEEK: UsagePoint[] = [41, 0, 63, 88, 52, 70, 157].map((turns, index) => {
  const start = new Date(startOfDay(NOW)).setDate(
    new Date(NOW).getDate() - (6 - index),
  );
  return {
    start,
    turns,
    groups: [],
    total: {
      tokens: {
        input: turns * 900,
        cacheRead: turns * 21_000,
        cacheWrite: turns * 2_400,
        output: turns * 1_100,
        thought: 0,
      },
      cost: { amount: turns * 0.031, currency: "USD", type: "currency" },
    },
  };
});

/** Claude's account, most of the way through its five-hour window. */
const NEAR_LIMIT: HarnessLimits[] = [
  {
    limitsId: "ulm_harness",
    harnessId: "claude",
    at: NOW,
    limits: {
      status: "warning",
      usingOverage: false,
      windows: [
        {
          id: "five_hour",
          utilization: 0.86,
          resetsAt: NOW + 72 * 60_000,
          durationMs: 5 * 3_600_000,
        },
        {
          id: "seven_day",
          utilization: 0.41,
          resetsAt: NOW + 3 * 86_400_000,
          durationMs: 7 * 86_400_000,
        },
      ],
    },
  },
];

/** Every glance the rows above make, a near limit first. */
const GLANCES = deriveGlances({
  limits: NEAR_LIMIT,
  turnsByHour: HOURS,
  week: WEEK,
  now: NOW,
});

const labelOf = (harnessId: string) =>
  harnessId === "claude" ? "Claude Code" : harnessId;

/** The Everything view as the app draws it, from derived places. */
function Everything({
  places,
  glances = GLANCES.filter((glance) => glance.kind !== "limit"),
  bare = false,
}: {
  places: ReturnType<typeof scene>;
  glances?: Glance[];
  /** The places alone, without the day over them. */
  bare?: boolean;
}) {
  const list = (shown: Place[]) => (
    <div className="flex flex-col gap-1 pt-2">
      {shown.map((place) => (
        <PlaceRow key={place.key} place={place} active={false} />
      ))}
    </div>
  );
  return (
    <>
      {!bare && (
        <DayHeaderView
          now={NOW}
          prompts={HOURS.reduce((sum, turns) => sum + turns, 0)}
          counts={{ waiting: places.waiting, running: places.running }}
          glances={glances}
          labelOf={labelOf}
        />
      )}
      {list(places.today)}
      {places.earlier.length > 0 && (
        <div className="flex flex-col pt-4">
          <SectionTitle>Earlier</SectionTitle>
          {list(places.earlier)}
        </div>
      )}
    </>
  );
}

/** One item on its own place, for the per-item rows. */
function itemScene(item: AttentionItem): ReturnType<typeof scene> {
  if (item.target.kind === "document") {
    return scene({
      documents: [],
      rounds: [roundOf(item, item.prompt ?? "")],
      sessions: [],
      items: [item],
    });
  }
  return scene({
    documents: [],
    rounds: [],
    sessions: item.task ? [item.task] : [],
    items: [item],
  });
}

/** A sidebar column of the given width: rail strip, then the panel. */
function SidebarFrame({ rem, children }: { rem: number; children: ReactNode }) {
  return (
    <div
      className="flex shrink-0 overflow-hidden rounded-xl border border-border bg-card"
      style={{ width: `${rem}rem` }}
    >
      <div className="w-8 shrink-0 border-e border-border/60" />
      <div className="flex min-w-0 flex-1 flex-col px-1.5 py-3">{children}</div>
    </div>
  );
}

/** The notification's own frame: the foot of a tool panel. */
function NoticeFrame({ rem, children }: { rem: number; children: ReactNode }) {
  return (
    <div
      className="flex shrink-0 flex-col justify-end overflow-hidden rounded-xl border border-border bg-card"
      style={{ width: `${rem}rem`, minHeight: "9rem" }}
    >
      <div className="flex min-h-0 flex-1">
        <div className="w-8 shrink-0 border-e border-border/60" />
        <div className="flex min-w-0 flex-1 flex-col justify-end">
          {children}
        </div>
      </div>
    </div>
  );
}

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      <div className="flex items-start gap-6">{children}</div>
    </section>
  );
}

function Notice({ items }: { items: AttentionItem[] }) {
  const [index, setIndex] = useState(0);
  return (
    <AttentionNoticeView
      items={items}
      index={index}
      onStep={setIndex}
      onHide={() => {}}
    />
  );
}

export function AttentionHarness() {
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );
  const toggleTheme = () => {
    document.documentElement.classList.toggle("dark");
    setDark(document.documentElement.classList.contains("dark"));
  };

  return (
    <div
      className="h-full overflow-auto bg-background p-8 text-foreground"
      // A catalog, not the app: swallow clicks before React sees them, so a
      // button can't navigate away or answer a made-up request. The pager
      // and the theme switch opt back in.
      onClickCapture={(event) => {
        const target = event.target as HTMLElement;
        if (
          target.closest("[data-harness-live]") ||
          target.closest("[aria-label='Next']")
        )
          return;
        event.stopPropagation();
        event.preventDefault();
      }}
    >
      <header className="mb-8 flex items-center gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold">Attention widgets</h1>
          <p className="text-sm text-muted-foreground">
            Every item the Everything view and the notification can show, from
            the real components, at the sidebar's three sizes. Clicks are inert
            here.
          </p>
        </div>
        <button
          type="button"
          data-harness-live
          onClick={toggleTheme}
          className="ms-auto rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent"
        >
          {dark ? "Light" : "Dark"}
        </button>
      </header>

      <div className="flex flex-col gap-12">
        {SCENES.map(({ label, places }) => (
          <Row key={label} title={`Everything · ${label}`}>
            {WIDTHS.map(({ label: width, rem }) => (
              <div key={rem} className="flex flex-col gap-2">
                <span className="text-xs text-muted-foreground">{width}</span>
                <SidebarFrame rem={rem}>
                  <Everything places={places} />
                </SidebarFrame>
              </div>
            ))}
          </Row>
        ))}

        <Row title="Day header · each glance (the app shows news first: a near limit or cache down; else one at random)">
          {GLANCES.map((glance) => (
            <SidebarFrame key={glance.kind} rem={15}>
              <DayHeaderView
                now={NOW}
                prompts={157}
                counts={{
                  waiting: glance.kind === "limit" ? 1 : 0,
                  running: 1,
                }}
                glances={[glance]}
                labelOf={labelOf}
              />
            </SidebarFrame>
          ))}
        </Row>

        <Row title="Day header · while the usage rows load">
          <SidebarFrame rem={15}>
            <DayHeaderView
              now={NOW}
              prompts={157}
              counts={{ waiting: 0, running: 1 }}
              glances={null}
              labelOf={labelOf}
            />
          </SidebarFrame>
        </Row>

        <Row title="All caught up · no places at all (a first launch)">
          {WIDTHS.map(({ rem }) => (
            <SidebarFrame key={rem} rem={rem}>
              <AllCaughtUp />
            </SidebarFrame>
          ))}
        </Row>

        {[
          ...ASKS.map((entry) => ({
            ...entry,
            label: `Needs you · ${entry.label}`,
          })),
          ...NEWS.map((entry) => ({ ...entry, label: `New · ${entry.label}` })),
        ].map(({ label, item }) => (
          <Row key={label} title={label}>
            {WIDTHS.map(({ rem }) => (
              <div key={rem} className="flex flex-col gap-3">
                <SidebarFrame rem={rem}>
                  <Everything places={itemScene(item)} bare />
                </SidebarFrame>
                <NoticeFrame rem={rem}>
                  <Notice items={[item]} />
                </NoticeFrame>
              </div>
            ))}
          </Row>
        ))}

        <Row title="Notification · an ask with a finished turn above it">
          {WIDTHS.map(({ rem }) => (
            <NoticeFrame key={rem} rem={rem}>
              <Notice items={[ASKS[0].item, NEWS[0].item]} />
            </NoticeFrame>
          ))}
        </Row>

        <Row title="Notification · three asks, paged (› steps)">
          {WIDTHS.map(({ rem }) => (
            <NoticeFrame key={rem} rem={rem}>
              <Notice items={[ASKS[0].item, ASKS[3].item, ASKS[4].item]} />
            </NoticeFrame>
          ))}
        </Row>

        <Row title="Notification · finished turns only, paged">
          {WIDTHS.map(({ rem }) => (
            <NoticeFrame key={rem} rem={rem}>
              <Notice items={NEWS.slice(0, 3).map((entry) => entry.item)} />
            </NoticeFrame>
          ))}
        </Row>
      </div>
      <div className={cn("h-12")} />
    </div>
  );
}
