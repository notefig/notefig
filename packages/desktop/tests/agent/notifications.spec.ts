/**
 * Notifications as toasts (components/notifications): what needs the user
 * arrives in the toaster from the notifications module — answerable there,
 * news gone in ten seconds, an ask until answered or dismissed — and not
 * over the tab it already shows in, nor beside the sidebar's Everything,
 * which lists it all.
 *
 *   npx playwright test --project=agent tests/agent/notifications.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { newScratchpad, setupTestDatabase } from "../setup/test-helpers";
import {
  openDocument,
  permissionCard,
  sendPrompt,
  sendWidgetPrompt,
  startMockSession,
  summonWidget,
  toolCards,
} from "./agent-helpers";

const toasts = (page: Page) => page.locator("[data-notification]");
const everything = (page: Page) => page.getByRole("button", { name: /^Everything/ });
/** The asking session's row in Everything. */
const sessionPlace = (page: Page) =>
  page.locator("[data-place]").filter({ hasText: "/permission-later" });

/** Counts the notes chimes play (modules/chimes): each is an oscillator. */
async function countChimeNotes(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { chimeNotes: number };
    w.chimeNotes = 0;
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      w.chimeNotes++;
      return create.call(this);
    };
  });
  return () => page.evaluate(() => (window as unknown as { chimeNotes: number }).chimeNotes);
}

/** A session whose agent asks in five seconds, with another tab in front
 *  by then — and the sidebar closed, unless `withEverything`. `mute` picks
 *  that option for notification sounds in settings first. */
async function askFromBehind(
  page: Page,
  name: string,
  { withEverything = false, mute }: { withEverything?: boolean; mute?: string } = {},
) {
  await setupTestDatabase(page, name);
  await startMockSession(page, `/workspace/${name}`);
  if (mute) {
    await page.keyboard.press("Control+Shift+Comma");
    const row = page
      .locator("div")
      .filter({ has: page.getByRole("heading", { name: "Notification sounds" }) })
      .filter({ has: page.getByRole("combobox") })
      .last();
    await row.getByRole("combobox").click();
    await page.getByRole("option", { name: mute }).click();
    await expect(row.getByRole("combobox")).toContainText("Muted until");
    await page.keyboard.press("Escape");
  }
  // The sidebar is open (on Sessions).
  if (withEverything) await everything(page).click();
  else await page.keyboard.press("Control+Backslash");
  await sendPrompt(page, "/permission-later");
  await newScratchpad(page);
}

test.describe("notifications", () => {
  test.setTimeout(60_000);

  test("an ask is answered from its toast; the news after it leaves on its own", async ({
    page,
  }) => {
    await askFromBehind(page, "notify-answer");
    const card = toasts(page).locator("[data-attention-card]");
    await expect(card).toContainText("npm test", { timeout: 15_000 });
    // What the agent said before asking says what it's for.
    await expect(card.locator("[data-attention-said]")).toHaveText("Let me take a look.");
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(card).toHaveCount(0);
    // The turn runs on and finishes: news of its own, for ten seconds (a
    // hovered toast holds).
    const finished = toasts(page).locator('[data-attention-pill="finished"]');
    await expect(finished.locator("[data-attention-outcome]")).toHaveText(
      "Finished · Done: npm test.",
    );
    await page.mouse.move(0, 0);
    await expect(finished).toHaveCount(0, { timeout: 15_000 });

    // The tool the user allowed ran.
    await page.keyboard.press("Control+Backslash");
    await sessionPlace(page).click();
    await expect(toolCards(page, "npm test").first()).toHaveAttribute(
      "data-tool-status",
      "completed",
    );
  });

  test("nothing toasts beside Everything, but the ask still chimes", async ({ page }) => {
    const chimeNotes = await countChimeNotes(page);
    await askFromBehind(page, "notify-everything", { withEverything: true });
    await expect(page.locator("[data-place]").filter({ hasText: "npm test" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(toasts(page)).toHaveCount(0);
    // The ask's two rising notes.
    await expect.poll(chimeNotes).toBe(2);
  });

  test("muted, an ask makes no sound", async ({ page }) => {
    const chimeNotes = await countChimeNotes(page);
    await askFromBehind(page, "notify-muted", { withEverything: true, mute: "Mute for 1 hour" });
    await expect(page.locator("[data-place]").filter({ hasText: "npm test" })).toBeVisible({
      timeout: 15_000,
    });
    expect(await chimeNotes()).toBe(0);
  });

  test("opening an ask from its toast takes the toast away: the chat asks it", async ({
    page,
  }) => {
    await askFromBehind(page, "notify-open");
    const card = toasts(page).locator("[data-attention-card]");
    await expect(card).toContainText("npm test", { timeout: 15_000 });
    await card.click();
    await expect(permissionCard(page)).toBeVisible();
    await expect(toasts(page)).toHaveCount(0);
  });

  test("swiping a toast away dismisses it: letting go is not opening it", async ({ page }) => {
    await askFromBehind(page, "notify-swipe");
    const card = toasts(page).locator("[data-attention-card]");
    await expect(card).toContainText("npm test", { timeout: 15_000 });
    const box = (await card.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + 20, { steps: 5 });
    await page.mouse.up();
    await expect(toasts(page)).toHaveCount(0);
    await expect(permissionCard(page)).toHaveCount(0);
  });

  test("a widget's ask is named by the file it's in, then its prompt", async ({ page }) => {
    await setupTestDatabase(page, "notify-widget");
    const editor = await openDocument(page, "/workspace/notify-widget", "notes.md", "# Notes\n\nText.\n");
    const widget = await summonWidget(page, editor);
    await sendWidgetPrompt(page, widget, "tidy this up /permission-later");
    await newScratchpad(page);
    const card = toasts(page).locator('[data-attention-card="approval"]');
    await expect(card).toContainText("npm test", { timeout: 15_000 });
    await expect(card.locator("[data-attention-title]")).toHaveText("notes.md");
    await expect(card).toContainText("tidy this up");
  });

  test("an ask stays until dismissed; Everything still lists it", async ({ page }) => {
    await askFromBehind(page, "notify-dismiss");
    await expect(toasts(page)).toContainText("npm test", { timeout: 15_000 });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(11_000);
    await expect(toasts(page)).toContainText("npm test");
    await toasts(page).getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(toasts(page)).toHaveCount(0);

    await page.keyboard.press("Control+Backslash");
    await everything(page).click();
    await expect(page.locator("[data-place]").filter({ hasText: "npm test" })).toBeVisible();
  });
});
