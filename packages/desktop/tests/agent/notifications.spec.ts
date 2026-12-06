/**
 * The notification (components/notifications): what needs the user,
 * on the right of the dock, from the notifications module — answerable
 * there, out of the way of the tab it already shows in, and of the
 * sidebar open on Everything, which lists it all.
 *
 *   npx playwright test --project=agent tests/agent/notifications.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { newScratchpad, setupTestDatabase } from "../setup/test-helpers";
import { permissionCard, sendPrompt, startMockSession, toolCards } from "./agent-helpers";

const notification = (page: Page) => page.locator("[data-notification]");
/** The asking session's row in Everything. */
const sessionPlace = (page: Page) =>
  page.locator("[data-place]").filter({ hasText: "/permission-later" });

/** A session whose agent asks in five seconds, with another tab in front
 *  by then. */
async function askFromBehind(page: Page, name: string) {
  await setupTestDatabase(page, name);
  await startMockSession(page, `/workspace/${name}`);
  await sendPrompt(page, "/permission-later");
  await newScratchpad(page);
}

test.describe("notifications", () => {
  test.setTimeout(60_000);

  test("an ask from a session behind another tab is answered from the notification", async ({
    page,
  }) => {
    await askFromBehind(page, "notify-answer");
    await page.keyboard.press("Control+Backslash");
    const card = notification(page).locator("[data-attention-card]");
    await expect(card).toContainText("npm test", { timeout: 15_000 });
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(card).toHaveCount(0);
    // The turn runs on and finishes: that is news of its own.
    await expect(notification(page).locator('[data-attention-pill="finished"]')).toBeVisible();

    // The turn ran on: the tool the user allowed completed.
    await page.keyboard.press("Control+Backslash");
    await sessionPlace(page).click();
    await expect(toolCards(page, "npm test").first()).toHaveAttribute(
      "data-tool-status",
      "completed",
    );
  });

  test("nothing shows over the session it is about, nor beside Everything", async ({ page }) => {
    await askFromBehind(page, "notify-placement");
    // The sidebar on Everything lists it: no notification.
    await page.getByRole("button", { name: /^Everything/ }).click();
    await expect(page.locator("[data-place]").filter({ hasText: "npm test" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(notification(page)).toHaveCount(0);

    // Closed, the notification shows it…
    await page.keyboard.press("Control+Backslash");
    await expect(notification(page)).toContainText("npm test");
    // …and opens the chat, whose own card asks the same: not repeated.
    await notification(page).locator("[data-attention-card]").click();
    await expect(permissionCard(page)).toBeVisible();
    await expect(notification(page)).toHaveCount(0);
  });

  test("× hides it until something newer arrives; Everything still lists it", async ({ page }) => {
    await askFromBehind(page, "notify-hide");
    await page.keyboard.press("Control+Backslash");
    await expect(notification(page)).toContainText("npm test", { timeout: 15_000 });
    await notification(page).getByRole("button", { name: "Hide until something new arrives", exact: true }).click();
    await expect(notification(page)).toHaveCount(0);

    await page.keyboard.press("Control+Backslash");
    await page.getByRole("button", { name: /^Everything/ }).click();
    await expect(page.locator("[data-place]").filter({ hasText: "npm test" })).toBeVisible();
  });
});
