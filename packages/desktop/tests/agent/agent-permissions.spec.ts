/**
 * Permission requests, live: the mock agent's `/permission N` asks before
 * each of N tools mid-turn (a short command, a long one, a read, an edit),
 * `/permission-later` asks after five seconds, and
 * `/permission-reject-only` offers no way to allow (see
 * src/modules/agents/mock-harness.ts). Through the real ACP client, agent
 * service, chat card and prompt widget: what reaches the user, what their
 * choice does to the turn, and what is granted without asking.
 *
 *   npx playwright test --project=agent tests/agent/agent-permissions.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestDatabase } from "../setup/test-helpers";
import {
  collectionStats,
  composer,
  composerButton,
  openDocument,
  permissionCard,
  sendAndSettle,
  sendPrompt,
  sendWidgetPrompt,
  startMockSession,
  summonWidget,
  toolCards,
  waitForIdle,
} from "./agent-helpers";

const DOC = "# Notes\n\nA paragraph to work on.\n";

const settledTurns = async (page: Page) => (await collectionStats(page)).settledTurns;

/** Type an "@" query and pick the row with this text. */
async function pick(page: Page, query: string, row: string | RegExp) {
  await page.keyboard.type(query);
  await page.getByRole("listbox").getByRole("option", { name: row }).first().click();
}

test.describe("agent permissions", () => {
  test.setTimeout(90_000);

  test("each ask waits on the user; Allow runs the tool, Deny skips it", async ({ page }) => {
    await setupTestDatabase(page, "perm-chat");
    await startMockSession(page, "/workspace/perm-chat");
    await sendPrompt(page, "/permission 2");

    const card = permissionCard(page);
    await expect(card).toContainText("npm test", { timeout: 15_000 });
    await expect(card.getByRole("button", { name: "Always" })).toBeVisible();
    await card.getByRole("button", { name: "Allow", exact: true }).click();

    // The next tool asks only once the first was answered.
    await expect(card).toContainText("git grep | xargs sed");
    await card.getByRole("button", { name: "Deny" }).click();
    await expect(card).toBeHidden();

    await waitForIdle(page);
    await expect(toolCards(page, "npm test").first()).toHaveAttribute("data-tool-status", "completed");
    await expect(toolCards(page, "git grep | xargs sed").first()).toHaveAttribute("data-tool-status", "failed");
    await expect(page.getByText("Done: npm test.")).toBeVisible();
    await expect(page.getByText("Skipped, as asked: git grep | xargs sed.")).toBeVisible();
  });

  test("an edit is the app's to grant: it holds the file, and nobody is asked", async ({ page }) => {
    await setupTestDatabase(page, "perm-edit");
    await startMockSession(page, "/workspace/perm-edit");
    // The fourth ask is the edit; answer the three before it.
    await sendPrompt(page, "/permission 4");
    const card = permissionCard(page);
    for (const title of ["npm test", "git grep | xargs sed", "Read package.json"]) {
      await expect(card).toContainText(title, { timeout: 15_000 });
      await card.getByRole("button", { name: "Allow", exact: true }).click();
    }
    await waitForIdle(page);
    await expect(page.getByText("Done: Edit README.md.")).toBeVisible();
  });

  test("stopping the turn while it waits takes the ask away", async ({ page }) => {
    await setupTestDatabase(page, "perm-stop");
    await startMockSession(page, "/workspace/perm-stop");
    await sendPrompt(page, "/permission");
    await expect(permissionCard(page)).toBeVisible({ timeout: 15_000 });

    await composerButton(page, "stop").click();
    await expect(permissionCard(page)).toBeHidden();
    await waitForIdle(page);
  });

  test("a reject-only ask offers just Deny", async ({ page }) => {
    await setupTestDatabase(page, "perm-reject-only");
    await startMockSession(page, "/workspace/perm-reject-only");
    await sendPrompt(page, "/permission-reject-only");

    const card = permissionCard(page);
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card.getByRole("button")).toHaveCount(1);
    await card.getByRole("button", { name: "Deny" }).click();
    await waitForIdle(page);
    await expect(page.getByText("Skipped, as asked: npm test.")).toBeVisible();
  });

  test("@permissions:auto grants without asking, until @permissions:ask", async ({ page }) => {
    await setupTestDatabase(page, "perm-auto");
    await startMockSession(page, "/workspace/perm-auto");

    await composer(page).click();
    await pick(page, "@permissions:", /^permissions: auto/);
    await page.keyboard.type(" /permission 2");
    const before = await settledTurns(page);
    await page.keyboard.press("Enter");
    await expect.poll(() => settledTurns(page), { timeout: 30_000 }).toBe(before + 1);
    await expect(permissionCard(page)).toHaveCount(0);
    await expect(page.getByText("Done: git grep | xargs sed.")).toBeVisible();

    // Still granting on the next prompt: the session keeps it.
    await sendAndSettle(page, "/permission");
    await expect(permissionCard(page)).toHaveCount(0);

    await composer(page).click();
    await pick(page, "@permissions:", /^permissions: ask/);
    await page.keyboard.type(" /permission");
    await page.keyboard.press("Enter");
    await expect(permissionCard(page)).toBeVisible({ timeout: 15_000 });
  });

  test("a project set to approve grants its sessions' asks", async ({ page }) => {
    await setupTestDatabase(page, "perm-project");
    await startMockSession(page, "/workspace/perm-project");

    await page.getByRole("button", { name: "Settings" }).first().click();
    const row = page
      .getByText(/Approve agents' requests in/)
      .locator("xpath=ancestor::*[.//*[@role='switch']][1]");
    await row.getByRole("switch").click();
    await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");

    await sendAndSettle(page, "/permission 2");
    await expect(permissionCard(page)).toHaveCount(0);
    await expect(page.getByText("Done: git grep | xargs sed.")).toBeVisible();
  });

  test("in the prompt widget, the ask is answered with its chips", async ({ page }) => {
    await setupTestDatabase(page, "perm-widget");
    const editor = await openDocument(page, "/workspace/perm-widget", "notes.md", DOC);
    const widget = await summonWidget(page, editor);
    // After the words: a widget's draft can't start with "/".
    await sendWidgetPrompt(page, widget, "tidy this up /permission");

    const ask = widget.locator("[data-permission-card]");
    await expect(ask).toContainText("npm test", { timeout: 15_000 });
    await ask.getByRole("button", { name: /Allow$/ }).click();
    await expect(widget.locator("[data-blob-phase]")).toHaveAttribute("data-blob-phase", "done", {
      timeout: 15_000,
    });
  });
});
