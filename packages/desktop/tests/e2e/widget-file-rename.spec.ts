/**
 * MET-262 and the agent-renames-its-scratchpad work: a prompt widget
 * belongs to its session, not to its file's path. Moving the file a
 * widget is in — the user renaming it, or the agent moving it with its own
 * tools while the turn runs — keeps the round going, keeps the widget in
 * the tab, and every place that names the widget's document names the new
 * path (the Everything view, a reload).
 */
import { test, expect, type Page } from "@playwright/test";
import {
  openFileInTree,
  openWorkspace,
  seedTestFiles,
  setupTestDatabase,
  waitForFileTree,
} from "../setup/test-helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

const ANSWER = "RENAME_SENTINEL: done.";

function widgets(page: Page) {
  return page.locator('[data-type="ai-prompt"]').locator("visible=true");
}

/** A turn that holds until the spec releases it (`__releaseTurn`), then
 *  optionally moves `move.from` to `move.to` natively, appends a line to
 *  `writeTo`, and answers. */
async function holdingScenario(
  page: Page,
  options: { move?: { from: string; to: string }; writeTo?: string } = {},
) {
  await page.evaluate(
    ({ answer, move, writeTo }) => {
      const w = window as any;
      w.__turnReleased = false;
      w.__releaseTurn = () => (w.__turnReleased = true);
      const mock = w.__mockAgent;
      mock.register("holding", () => async (ctx: any) => {
        w.__turnStarted = true;
        while (!w.__turnReleased) {
          if (ctx.signal.aborted) return { stopReason: "cancelled" };
          await ctx.sleep(50);
        }
        if (move) await ctx.moveNatively(move.from, move.to);
        if (writeTo) {
          // An edit, as an agent's edit tool makes one: what the file
          // holds (the widget's marker with it), plus a line.
          const { content } = await ctx.request("fs/read_text_file", {
            sessionId: ctx.sessionId,
            path: writeTo,
          });
          await ctx.request("fs/write_text_file", {
            sessionId: ctx.sessionId,
            path: writeTo,
            content: `${content}\nWRITTEN_AFTER_MOVE\n`,
          });
        }
        ctx.emit({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: answer },
        });
        return { stopReason: "end_turn" };
      });
      mock.configure({ scenario: "holding" });
    },
    { answer: ANSWER, ...options },
  );
}

async function openDoc(page: Page, ws: string, name: string) {
  await setupTestDatabase(page, ws.split("/").pop()!);
  await openWorkspace(page, ws);
  await seedTestFiles(page, [
    { path: `${ws}/${name}`, content: "para one\n\npara two\n", type: "file" as const },
  ]);
  await page.reload();
  await waitForFileTree(page, name);
  await openFileInTree(page, name);
  const editor = page.locator(".ProseMirror").locator("visible=true").first();
  await editor.waitFor();
  return editor;
}

async function sendFromNewWidget(page: Page, editor: ReturnType<Page["locator"]>) {
  await editor.locator("p").first().click({ position: { x: 1, y: 8 } });
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(300);
  await page.keyboard.type("/");
  await expect(widgets(page)).toHaveCount(1, { timeout: 10000 });
  await page.keyboard.type("tidy this");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => (window as any).__turnStarted === true);
  // The marker reaches the file before anything moves it.
  await page.waitForTimeout(2500);
}

/** The stored rounds' documents, as the Everything view reads them. */
async function roundDocuments(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    (window as any).__notefigCore.promptRounds.collection.toArray.map(
      (row: any) => row.documentPath,
    ),
  );
}

test.describe("prompt widget vs moving its file", () => {
  test.setTimeout(120000);

  test("the user renames the open file while its widget works", async ({ page }) => {
    const WS = "/workspace/widget-rename-user";
    const editor = await openDoc(page, WS, "draft.md");
    await holdingScenario(page);
    await sendFromNewWidget(page, editor);

    await page.evaluate(
      async ({ ws }) => {
        const core = (window as any).__notefigCore;
        await core.tabs.renameOpenFile({
          files: core.workspace(ws).files,
          oldPath: `${ws}/draft.md`,
          newPath: `${ws}/renamed.md`,
        });
      },
      { ws: WS },
    );
    await waitForFileTree(page, "renamed.md");
    await expect(widgets(page)).toHaveCount(1, { timeout: 10000 });
    await expect(widgets(page).first().locator('[data-blob-phase="running"]')).toBeVisible();

    await page.evaluate(() => (window as any).__releaseTurn());
    await expect(widgets(page).first().locator('[data-blob-phase="done"]')).toBeVisible({
      timeout: 30000,
    });
    await expect(widgets(page).first()).toContainText(ANSWER);
    await expect.poll(() => roundDocuments(page)).toEqual([`${WS}/renamed.md`]);
  });

  test("the agent moves the open file while its widget works", async ({ page }) => {
    const WS = "/workspace/widget-rename-agent";
    const editor = await openDoc(page, WS, "untitled.md");
    await holdingScenario(page, {
      move: { from: `${WS}/untitled.md`, to: `${WS}/meeting-notes.md` },
      writeTo: `${WS}/meeting-notes.md`,
    });
    await sendFromNewWidget(page, editor);

    await page.evaluate(() => (window as any).__releaseTurn());
    await waitForFileTree(page, "meeting-notes.md");
    // The tab followed the file: the widget is still on screen, and the
    // agent's write to the new path landed in it.
    await expect(editor).toContainText("WRITTEN_AFTER_MOVE", { timeout: 30000 });
    await expect(widgets(page)).toHaveCount(1);
    await expect(widgets(page).first().locator('[data-blob-phase="done"]')).toBeVisible({
      timeout: 30000,
    });
    await expect(widgets(page).first()).toContainText(ANSWER);
    await expect.poll(() => roundDocuments(page)).toEqual([`${WS}/meeting-notes.md`]);

    // MET-262: the Everything view's place for the widget's document is the
    // moved file, and opening it lands on the widget.
    await page.evaluate((path) => (window as any).__notefigCore.tabs.close(path), `${WS}/meeting-notes.md`);
    await page.getByRole("button", { name: "Everything", exact: true }).click();
    const place = page.locator('[data-place="document"]', { hasText: "meeting-notes.md" });
    await expect(place).toBeVisible();
    await expect(page.locator('[data-place="document"]', { hasText: "untitled.md" })).toHaveCount(0);
    await place.click();
    await expect(widgets(page).first().locator('[data-blob-phase="done"]')).toBeVisible({
      timeout: 15000,
    });

    // After a reload the widget comes back in the moved file, settled.
    await page.getByRole("button", { name: "widget-rename-agent", exact: true }).click();
    await page.waitForTimeout(2500);
    await page.reload();
    await waitForFileTree(page, "meeting-notes.md");
    await openFileInTree(page, "meeting-notes.md");
    await expect(widgets(page).first().locator('[data-blob-phase="done"]')).toBeVisible({
      timeout: 15000,
    });
  });

  test("what the user typed just before the agent moved the file lands in the moved file", async ({
    page,
  }) => {
    const WS = "/workspace/widget-rename-typing";
    const editor = await openDoc(page, WS, "untitled.md");
    await holdingScenario(page, {
      move: { from: `${WS}/untitled.md`, to: `${WS}/plan.md` },
    });
    await sendFromNewWidget(page, editor);

    // Typed, and the agent moves the file inside the autosave's debounce.
    await editor.locator("p", { hasText: "para two" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" TYPED_BEFORE_MOVE");
    await page.evaluate(() => (window as any).__releaseTurn());

    await waitForFileTree(page, "plan.md");
    await expect(widgets(page).first().locator('[data-blob-phase="done"]')).toBeVisible({
      timeout: 30000,
    });
    const disk = () =>
      page.evaluate(async (ws) => {
        const fs = (window as any).__notefigCore.platform.fs;
        const read = await fs.readFiles([`${ws}/untitled.md`, `${ws}/plan.md`]);
        return read.succeeded.map((file: any) => [file.path, file.content.includes("TYPED_BEFORE_MOVE")]);
      }, WS);
    // The old path stays gone; the edit is in the moved file.
    await expect.poll(disk).toEqual([[`${WS}/plan.md`, true]]);
    await expect(editor).toContainText("TYPED_BEFORE_MOVE");
  });
});
