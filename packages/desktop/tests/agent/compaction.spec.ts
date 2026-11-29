/**
 * Context compaction: a context past 70% colors the composer's context chip
 * and offers to compact beside it; compacting — from that button, or from
 * the `@context:compact` directive in the chat or a document's widget —
 * shows as a "Compacting…" shimmer that is gone once the harness reports
 * the compaction done. The mock compacts the way Claude does (ACP
 * `compaction_update`s, then a smaller context).
 *
 *   npx playwright test --project=agent tests/agent/compaction.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestDatabase } from "../setup/test-helpers";
import {
  collectionStats,
  composer,
  openDocument,
  sendAndSettle,
  sendWidgetPrompt,
  startMockSession,
  summonWidget,
} from "./agent-helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Fill the session's context as a harness's `usage_update` would. */
async function fillContext(page: Page, used: number) {
  await page.evaluate((used) => {
    const { agentStore } = (window as any).__notefigCore;
    const [task] = agentStore.tasks.toArray;
    agentStore.tasks.update(task.taskId, (draft: any) => {
      draft.usage = { ...draft.usage, context: { used, size: 200_000 } };
    });
  }, used);
}

const chip = (page: Page) => page.getByTestId("session-usage");
const compactButton = (page: Page) => page.getByTestId("session-compact");
const compacting = (page: Page) => page.getByTestId("agent-compacting");

async function settled(page: Page, count: number) {
  await expect
    .poll(async () => (await collectionStats(page)).settledTurns, { timeout: 60_000 })
    .toBe(count);
}

test("a full context offers to compact, and compacting shows only while it runs", async ({
  page,
}) => {
  await setupTestDatabase(page, "compaction-chat");
  await startMockSession(page, "/workspace/compaction-chat");
  await sendAndSettle(page, "hello");

  // Room left: a quiet chip, nothing offered.
  await expect(chip(page)).toHaveClass(/text-muted-foreground/);
  await expect(compactButton(page)).toHaveCount(0);

  await fillContext(page, 150_000);
  await expect(chip(page)).toHaveClass(/text-warning/);
  await compactButton(page).click();

  await expect(compacting(page)).toHaveText("Compacting…");
  await expect(compacting(page)).toHaveCount(0, { timeout: 10_000 });
  await settled(page, 2);
  // The harness reported the freed context; nothing left to offer.
  await expect(chip(page)).toHaveText("4k / 200k");
  await expect(chip(page)).toHaveClass(/text-muted-foreground/);
  await expect(compactButton(page)).toHaveCount(0);
  // No bubble and no leftover text for the compaction's own turn: just
  // the line where it finished, which opens its summary.
  await expect(page.getByText("Compact the conversation")).toHaveCount(0);
  const divider = page.locator("[data-compaction]");
  await expect(divider).toHaveCount(1);
  await divider.getByText("Conversation compacted").click();
  await expect(divider.getByText("The conversation so far, summarized.")).toBeVisible();

  // The "@" menu offers it as its own directive, not as a skill.
  const menu = page.getByRole("listbox");
  await composer(page).click();
  await page.keyboard.type("@skill:");
  await expect(menu.getByRole("option").first()).toBeVisible();
  await expect(menu.getByRole("option", { name: /compact/ })).toHaveCount(0);
  for (let i = 0; i < "@skill:".length; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("@context:");
  await menu.getByRole("option", { name: /compact/ }).click();
  await page.keyboard.press("Enter");
  await expect(compacting(page)).toBeVisible();
  await expect(compacting(page)).toHaveCount(0, { timeout: 10_000 });
  await settled(page, 3);
  await expect(divider).toHaveCount(2);

  // Gone after a reload: the line is the live session's, never stored.
  await page.reload();
  await expect(composer(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-compaction]")).toHaveCount(0);
});

test("a widget's compact prompt shows the compaction on its status row", async ({
  page,
}) => {
  await setupTestDatabase(page, "compaction-widget");
  const editor = await openDocument(
    page,
    "/workspace/compaction-widget",
    "notes.md",
    "# Notes\n\nSome text.\n",
  );
  const widget = await summonWidget(page, editor);
  await sendWidgetPrompt(page, widget, "@context:compact ");

  await expect(widget.getByText("Compacting…")).toBeVisible({ timeout: 15_000 });
  await expect(widget.getByText("Compacting…")).toHaveCount(0, { timeout: 10_000 });
  await settled(page, 1);
});
