/**
 * A working session's shape, not a clean one: three workspaces open, six
 * agent chats and four scratchpads in tabs beside the file being read,
 * and the agent history behind the sidebar's Everything view — sessions in
 * every workspace, prompt rounds across their documents, recent documents.
 * The action SLOs (actions.spec.ts) run against one workspace and one
 * chat; this measures the same actions where the Everything view and the
 * open tabs have something to keep current.
 *
 * Local only for now (PERF_WORKING_SESSION=1): its numbers aren't SLOs
 * until they have a baseline.
 */
import { test, expect, type Page } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { perfWorkspace, README_SENTINEL } from "./fixture";
import { action, installProbe, readSamples } from "./latency";
import { saveSamples } from "./results";
import { withShim } from "./shim";

test.skip(!process.env.PERF_WORKING_SESSION, "PERF_WORKING_SESSION=1 runs it");

/** The app's Mod: Control on the Chrome device (a Windows page), Meta on
 *  the Safari one (PERF_MOD=Meta). */
const MOD = process.env.PERF_MOD ?? "Control";
const ROUNDS = Number(process.env.PERF_ACTION_ROUNDS ?? 10);
const labelFor = (label: string, round: number) =>
  round === 0 ? `${label}:warmup` : label;

/** Sessions per workspace; the first two of each are open as chat tabs. */
const SESSIONS = 12;
const CHAT_TABS_PER_WORKSPACE = 2;
/** Turns in an open chat's transcript, and in every other session. */
const OPEN_CHAT_TURNS = 40;
const OTHER_TURNS = 4;
/** Documents per workspace that prompt widgets ran in, and rounds each. */
const WIDGET_DOCUMENTS = 8;
const ROUNDS_PER_DOCUMENT = 5;

/** A small workspace beside the perf one: notes and two scratchpads. */
async function smallWorkspace(name: string): Promise<string> {
  const root = path.join(os.tmpdir(), `notefig-perf-extra-${name}`);
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(path.join(root, ".notefig", "scratchpads"), {
    recursive: true,
  });
  for (let i = 0; i < 40; i++)
    await fs.writeFile(
      path.join(root, `note-${i}.md`),
      `# ${name} note ${i}\n\nSome text for note ${i} of ${name}.\n`,
    );
  for (const pad of ["first", "second"])
    await fs.writeFile(
      path.join(root, ".notefig", "scratchpads", `${pad}.md`),
      `Scratchpad ${name} ${pad}\n`,
    );
  return root;
}

type Core = {
  agentStore: Record<
    "tasks" | "turns" | "entries",
    { insert(row: object): unknown }
  >;
  promptRounds: { collection: { insert(row: object): unknown } };
  recentDocuments: { touch(path: string, at: number): Promise<void> };
  seen: { markSeen(target: object, at: number): Promise<void> };
};

interface SessionSeed {
  taskId: string;
  workspacePath: string;
  title: string;
  at: number;
  turns: number;
}

/** In the page: a chat session and its transcript. */
function seedSession(seed: SessionSeed): void {
  const { agentStore } = (window as unknown as { __notefigCore: Core })
    .__notefigCore;
  const { taskId, workspacePath, at } = seed;
  agentStore.tasks.insert({
    taskId,
    workspacePath,
    title: seed.title,
    status: "idle",
    harnessId: "claude",
    sessionId: `session_${taskId}`,
    createdAt: at - 3_600_000,
    updatedAt: at,
  });
  for (let t = 0; t < seed.turns; t++) {
    const turnId = `trn_${taskId}_${String(t).padStart(4, "0")}`;
    agentStore.turns.insert({
      turnId,
      taskId,
      sessionId: `session_${taskId}`,
      status: "completed",
      startedAt: at - (seed.turns - t) * 60_000,
    });
    const entry = (n: number, type: string, text: string) =>
      agentStore.entries.insert({
        id: `evt_${turnId}_${n}`,
        taskId,
        turnId,
        type,
        text,
        createdAt: at,
      });
    entry(0, "user", `Question ${t} about ${workspacePath}`);
    entry(
      1,
      "assistant",
      `## Answer ${t}\n\nA reply with a **list**:\n\n- one\n- two\n\n\`\`\`ts\nconst x = ${t};\n\`\`\`\n`,
    );
  }
}

/** In the page: a document's prompt widget — its session (no transcript),
 *  its rounds — and the document among the recent ones. */
async function seedWidget(
  seed: SessionSeed & { documentPath: string },
): Promise<void> {
  const { agentStore, promptRounds, recentDocuments } = (
    window as unknown as { __notefigCore: Core }
  ).__notefigCore;
  const { taskId, workspacePath, documentPath, at } = seed;
  agentStore.tasks.insert({
    taskId,
    workspacePath,
    title: seed.title,
    status: "idle",
    harnessId: "claude",
    sessionId: `session_${taskId}`,
    createdAt: at - 3_600_000,
    updatedAt: at,
  });
  for (let r = 0; r < seed.turns; r++) {
    const turnId = `trn_${taskId}_${r}`;
    const startedAt = at - (seed.turns - r) * 60_000;
    agentStore.turns.insert({
      turnId,
      taskId,
      sessionId: `session_${taskId}`,
      status: "completed",
      startedAt,
    });
    promptRounds.collection.insert({
      turnId,
      taskId,
      workspaceKey: workspacePath,
      workspacePath,
      documentPath,
      prompt: `Rewrite section ${r} of the note`,
      status: "completed",
      startedAt,
      settledAt: startedAt + 30_000,
    });
  }
  await recentDocuments.touch(documentPath, at);
}

/** In the page: each target seen at its time. */
async function markSeen(
  targets: { kind: string; id: string; at: number }[],
): Promise<void> {
  const { seen } = (window as unknown as { __notefigCore: Core }).__notefigCore;
  for (const { at, ...target } of targets) await seen.markSeen(target, at);
}

/** One workspace's history: chat sessions (the first few open as tabs)
 *  and widget documents, every one read a minute after it settled but the
 *  first of each. */
function planWorkspace(
  w: number,
  workspacePath: string,
  documents: string[],
  now: number,
) {
  const hour = 3_600_000;
  const sessions = Array.from({ length: SESSIONS }, (_, s) => ({
    taskId: `task_perf_${w}_${s}`,
    workspacePath,
    title: `Session ${w}.${s}`,
    at: now - (s * 7 + w) * hour,
    turns: s < CHAT_TABS_PER_WORKSPACE ? OPEN_CHAT_TURNS : OTHER_TURNS,
  }));
  const widgets = documents
    .slice(0, WIDGET_DOCUMENTS)
    .map((documentPath, d) => ({
      taskId: `task_widget_${w}_${d}`,
      workspacePath,
      documentPath,
      title: `Widget ${w}.${d}`,
      at: now - (d * 5 + w) * hour,
      turns: ROUNDS_PER_DOCUMENT,
    }));
  const read = [
    ...sessions
      .slice(1)
      .map((seed) => ({ kind: "task", id: seed.taskId, at: seed.at + 60_000 })),
    ...widgets
      .slice(1)
      .map((seed) => ({
        kind: "document",
        id: seed.documentPath,
        at: seed.at + 60_000,
      })),
  ];
  const chatTabs = sessions
    .slice(0, CHAT_TABS_PER_WORKSPACE)
    .map((seed) => `agent:${seed.taskId}`);
  return { sessions, widgets, read, chatTabs };
}

/** The agent history in every workspace. Returns the chat tab ids. */
async function seedHistory(
  page: Page,
  workspaces: string[],
  documents: string[][],
): Promise<string[]> {
  const now = Date.now();
  const plans = workspaces.map((workspacePath, w) =>
    planWorkspace(w, workspacePath, documents[w]!, now),
  );
  for (const plan of plans) {
    for (const seed of plan.sessions) await page.evaluate(seedSession, seed);
    for (const seed of plan.widgets) await page.evaluate(seedWidget, seed);
  }
  await page.evaluate(
    markSeen,
    plans.flatMap((plan) => plan.read),
  );
  return plans.flatMap((plan) => plan.chatTabs);
}

const sidebarWidth = (page: Page) =>
  page.evaluate(() => {
    const column = document.querySelector<HTMLElement>("[data-sidebar]");
    return column?.checkVisibility()
      ? Math.round(column.getBoundingClientRect().width)
      : 0;
  });

async function focusTab(page: Page, tabId: string): Promise<void> {
  await page.evaluate((tabId) => {
    const { tabs } = (window as unknown as { __notefigCore: any })
      .__notefigCore;
    tabs.select(tabId);
    tabs.focus(tabId);
  }, tabId);
  await page.waitForTimeout(500);
}

test("actions in a working session", async ({ page }) => {
  const main = await perfWorkspace();
  const extra = [await smallWorkspace("b"), await smallWorkspace("c")];
  const workspaces = [main, ...extra];
  const readme = path.join(main, "README.md");
  const pads = [
    path.join(extra[0]!, ".notefig", "scratchpads", "first.md"),
    path.join(extra[0]!, ".notefig", "scratchpads", "second.md"),
    path.join(extra[1]!, ".notefig", "scratchpads", "first.md"),
    path.join(extra[1]!, ".notefig", "scratchpads", "second.md"),
  ];
  const documents = [
    Array.from({ length: WIDGET_DOCUMENTS }, (_, d) =>
      path.join(main, `area-${d}`, "topic-0", "note-0.md"),
    ),
    ...extra.map((root) =>
      Array.from({ length: WIDGET_DOCUMENTS }, (_, d) =>
        path.join(root, `note-${d}.md`),
      ),
    ),
  ];

  await withShim(async () => {
    await installProbe(page);
    await page.goto("/");
    await page.waitForFunction(() => Boolean(window.__notefigTest));
    for (const workspace of [...extra, main])
      await page.evaluate(
        (workspace) => window.__notefigTest.openProject(workspace),
        workspace,
      );
    const chatTabs = await seedHistory(page, workspaces, documents);
    // The tab strip of the debug report: chats, scratchpads, the file.
    await page.evaluate(
      (tabIds) => {
        const { tabs } = (window as unknown as { __notefigCore: any })
          .__notefigCore;
        for (const tabId of tabIds) tabs.open(tabId, { intent: "new-tab" });
      },
      [...chatTabs, ...pads, readme],
    );
    // The perf workspace in front, its sidebar on the Everything view.
    await page.evaluate(async (main) => {
      const core = (window as unknown as { __notefigCore: any }).__notefigCore;
      await core.workspace(main).focus();
      const params = new URLSearchParams(core.url.search());
      params.delete("sidebarView");
      core.url.setSearch(`?${params}`, { replace: true });
    }, main);
    await expect(
      page.locator(".ProseMirror", { hasText: README_SENTINEL }),
    ).toBeVisible({ timeout: 30_000 });
    // The Everything view listing the seeded history (main's rows and
    // this branch's places both name the session).
    await expect(
      page.locator("[data-sidebar]").getByText("Session 0.0").first(),
    ).toBeVisible({
      timeout: 30_000,
    });
    await page.waitForTimeout(3000);

    // A file that isn't open, from the palette (it replaces README.md).
    for (let i = 0; i <= ROUNDS; i++) {
      await focusTab(page, readme);
      await page.keyboard.press(`${MOD}+p`);
      await page.waitForTimeout(500);
      await page.keyboard.type(`topic-${i}/note-${i + 10}`);
      await page.waitForTimeout(300);
      const value = await page
        .locator("[cmdk-item][data-selected=true]")
        .getAttribute("data-value");
      const match = value?.match(/area-(\d+)\/topic-(\d+)\/note-(\d+)\.md$/);
      expect(match, `palette picked ${value}`).toBeTruthy();
      const [, a, t, n] = match!;
      await action(
        page,
        labelFor("session-file-open", i),
        { selector: ".ProseMirror", text: `Note ${a}.${t}.${n}` },
        () => page.keyboard.press("Enter"),
      );
      await page.evaluate(
        (readme) =>
          (window as unknown as { __notefigCore: any }).__notefigCore.tabs.open(
            readme,
            { intent: "replace" },
          ),
        readme,
      );
      await expect(
        page.locator(".ProseMirror", { hasText: README_SENTINEL }),
      ).toBeVisible();
      await page.waitForTimeout(500);
    }

    // Across workspaces, by clicking the tab: README.md ↔ a scratchpad
    // of another workspace.
    for (let i = 0; i <= ROUNDS; i++) {
      await action(
        page,
        labelFor("session-tab-switch", i),
        { selector: ".ProseMirror", text: "Scratchpad " },
        () => page.getByTitle("second.md", { exact: true }).last().click(),
      );
      await page.waitForTimeout(300);
      await action(
        page,
        labelFor("session-tab-switch", i),
        { selector: ".ProseMirror", text: README_SENTINEL },
        () => page.getByTitle("README.md", { exact: true }).last().click(),
      );
      await page.waitForTimeout(300);
    }

    // A chat tab, from the file, and back.
    for (let i = 0; i <= ROUNDS; i++) {
      await action(
        page,
        labelFor("session-chat-open", i),
        {
          selector: '[data-entry-type="assistant"]',
          text: `Answer ${OPEN_CHAT_TURNS - 1}`,
        },
        () => page.getByTitle("Session 1.0", { exact: true }).last().click(),
      );
      await page.waitForTimeout(300);
      await page.getByTitle("README.md", { exact: true }).last().click();
      await expect(
        page.locator(".ProseMirror", { hasText: README_SENTINEL }),
      ).toBeVisible();
      await page.waitForTimeout(300);
    }

    // The sidebar, on the Everything view.
    await focusTab(page, readme);
    const open = await sidebarWidth(page);
    for (let i = 0; i <= ROUNDS; i++) {
      await action(
        page,
        labelFor("session-sidebar-close", i),
        { selector: "[data-sidebar]", narrowerThan: open - 0.5 },
        () => page.keyboard.press(`${MOD}+\\`),
      );
      await expect.poll(() => sidebarWidth(page)).toBe(0);
      await page.waitForTimeout(300);
      await action(
        page,
        labelFor("session-sidebar-open", i),
        { selector: "[data-sidebar]", widerThan: 0.5 },
        () => page.keyboard.press(`${MOD}+\\`),
      );
      await expect.poll(() => sidebarWidth(page)).toBe(open);
      await page.waitForTimeout(300);
    }

    await saveSamples("working-session", await readSamples(page));
    await page.goto("about:blank");
  });
});
