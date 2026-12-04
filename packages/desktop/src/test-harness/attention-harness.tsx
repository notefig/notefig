/**
 * Dev-only attention catalog (route: /__harness/attention).
 *
 * Every widget the attention model can put in front of the user, rendered
 * by the real components from realistic made-up items, at the sidebar's
 * narrowest, default and widest sizes: the Everything view's sections
 * (Running, Needs you, New) and the notification each item becomes at the
 * foot of the sidebar. For iterating on how they look; clicks do nothing
 * here, so nothing navigates away.
 */
import { useState, type ReactNode } from "react";
import { cn } from "@notefig/ui/utils";
import type { AgentPermissionRequestRow, AgentTaskRow } from "@/modules/agents/react";
import type { AttentionItem } from "@/utils/attention";
import {
  AllCaughtUp,
  NeedsYouSection,
  NewSection,
} from "@/components/attention/attention-sections";
import { AttentionNoticeView } from "@/components/attention/attention-notice";
import { RunningSectionView, type RunningRowData } from "@/components/attention/running-section";

const NOW = Date.now();
const MIN = 60_000;

/** The sidebar's sizes (use-sidebar-resize): the rail takes 2rem of each. */
const WIDTHS = [
  { label: "Default and narrowest · 15rem", rem: 15 },
  { label: "Wider · 20rem", rem: 20 },
  { label: "Widest · 26rem", rem: 26 },
]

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
  const names = { allow_once: "Allow", allow_always: "Always allow", reject_once: "Reject" };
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

const rename = task("t_rename", "Rename formatTimeAgoShort to formatShortAge", NOTEFIG, {
  status: "running",
});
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
      permission: permission(rename.taskId, "Edit packages/desktop/src/utils/format.ts"),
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
      question: "Which branch should the desktop release notes be written against?",
      prompt: "Target branch for desktop release notes",
    }),
  },
];

const tests = task("t_tests", "Attention utils unit test run", NOTEFIG);
const explain = task("t_explain", "What seen.ts does and why", NOTEFIG);
const renamed = task("t_renamed", "Rename formatTimeAgoShort to formatShortAge", NOTEFIG);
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
      preview: "seen.ts keeps a saved record of when you last looked at each \"target\".",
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
    item: sessionItem(untitled, 41, { preview: "Hi! What would you like to work on?" }),
  },
];

const RUNNING: RunningRowData[] = [
  {
    key: "r1",
    title: "Rename formatTimeAgoShort to formatShortAge",
    workspaceKey: NOTEFIG,
    step: "Edit packages/desktop/src/components/attention/attention-item.tsx",
    startedAt: NOW - 252_000,
    onOpen: () => {},
  },
  {
    key: "r2",
    title: "Attention utils unit test run",
    workspaceKey: NOTEFIG,
    step: "npx vitest run src/utils/__tests__/attention.test.ts",
    startedAt: NOW - 38_000,
    onOpen: () => {},
  },
  {
    key: "r3",
    title: "Customer interview themes summary",
    workspaceKey: HANDBOOK,
    startedAt: NOW - 3_900_000,
    onOpen: () => {},
  },
];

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
        <div className="flex min-w-0 flex-1 flex-col justify-end">{children}</div>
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
  return <AttentionNoticeView items={items} index={index} onStep={setIndex} onHide={() => {}} />;
}

export function AttentionHarness() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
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
        if (target.closest("[data-harness-live]") || target.closest("[aria-label='Next']")) return;
        event.stopPropagation();
        event.preventDefault();
      }}
    >
      <header className="mb-8 flex items-center gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold">Attention widgets</h1>
          <p className="text-sm text-muted-foreground">
            Every item the Everything view and the notification can show, from the real
            components, at the sidebar's three sizes. Clicks are inert here.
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
        <Row title="Everything · the full view">
          {WIDTHS.map(({ label, rem }) => (
            <div key={rem} className="flex flex-col gap-2">
              <span className="text-xs text-muted-foreground">{label}</span>
              <SidebarFrame rem={rem}>
                <RunningSectionView rows={RUNNING.slice(0, 2)} now={NOW} />
                <NeedsYouSection items={ASKS.slice(0, 3).map((ask) => ask.item)} />
                <NewSection items={NEWS.slice(0, 4).map((entry) => entry.item)} />
              </SidebarFrame>
            </div>
          ))}
        </Row>

        <Row title="All caught up · nothing running or waiting">
          {WIDTHS.map(({ rem }) => (
            <SidebarFrame key={rem} rem={rem}>
              <AllCaughtUp />
            </SidebarFrame>
          ))}
        </Row>

        <Row title="Running">
          {WIDTHS.map(({ rem }) => (
            <SidebarFrame key={rem} rem={rem}>
              <RunningSectionView rows={RUNNING} now={NOW} />
            </SidebarFrame>
          ))}
        </Row>

        {ASKS.map(({ label, item }) => (
          <Row key={label} title={`Needs you · ${label}`}>
            {WIDTHS.map(({ rem }) => (
              <div key={rem} className="flex flex-col gap-3">
                <SidebarFrame rem={rem}>
                  <NeedsYouSection items={[item]} />
                </SidebarFrame>
                <NoticeFrame rem={rem}>
                  <Notice items={[item]} />
                </NoticeFrame>
              </div>
            ))}
          </Row>
        ))}

        {NEWS.map(({ label, item }) => (
          <Row key={label} title={`New · ${label}`}>
            {WIDTHS.map(({ rem }) => (
              <div key={rem} className="flex flex-col gap-3">
                <SidebarFrame rem={rem}>
                  <NewSection items={[item]} />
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
