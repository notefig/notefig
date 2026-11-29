/**
 * In-document links (MET-264): a "#heading" link moves to the heading it
 * names, and "file.md#heading" opens the file there — the README table of
 * contents case. Followed from the link's bubble menu, or outright with
 * Mod+click.
 */
import { test, expect, type Page } from "@playwright/test";
import {
  setupTestDatabase,
  seedTestFiles,
  waitForFileTree,
  openWorkspace,
  openFileInTree,
} from "../setup/test-helpers";

const WS = "/heading-links-ws";

// Filler on both sides: the linked heading starts well below the fold,
// and enough follows it that it can scroll up to the top.
const filler = Array.from(
  { length: 60 },
  (_, i) => `Filler paragraph ${i + 1}.\n`,
).join("\n");

const GUIDE = [
  "# Guide",
  "",
  "- [Power & Startup](#2-power--startup)",
  "- [Other setup](other.md#second-part)",
  "",
  filler,
  "## 2. Power & Startup",
  "",
  "Hold the button.",
  "",
  filler,
].join("\n");

const OTHER = ["# Other", "", filler, "## Second part", "", filler].join("\n");

async function bootWorkspace(page: Page, testName: string) {
  await setupTestDatabase(page, testName);
  await openWorkspace(page, WS);
  await seedTestFiles(page, [
    { path: `${WS}/guide.md`, content: GUIDE },
    { path: `${WS}/other.md`, content: OTHER },
  ]);
  await page.reload();
  await waitForFileTree(page);
}

/** Put the caret in a link, then press its bubble menu's open button. */
async function followLink(page: Page, linkText: string, buttonTitle: RegExp) {
  await page.locator(".ProseMirror a", { hasText: linkText }).click();
  await page.getByTitle(buttonTitle).click();
}

/** Whether `heading` sits in the top part of the viewport. */
async function nearTop(page: Page, heading: string) {
  return page
    .locator(".ProseMirror h2", { hasText: heading })
    .evaluate((el) => {
      const { top } = el.getBoundingClientRect();
      return top >= 0 && top < window.innerHeight / 3;
    });
}

function caretHeading(page: Page) {
  return page.evaluate(
    () =>
      window.getSelection()?.anchorNode?.parentElement?.closest("h2")
        ?.textContent ?? "",
  );
}

test.describe("heading links", () => {
  test("a #heading link moves to the heading in the same document", async ({
    page,
  }) => {
    await bootWorkspace(page, "heading-links-same-doc");
    await openFileInTree(page, "guide.md");
    await expect(page.locator(".ProseMirror").first()).toBeVisible();
    expect(await nearTop(page, "2. Power & Startup")).toBe(false);

    await followLink(page, "Power & Startup", /^Go to heading$/);

    await expect.poll(() => nearTop(page, "2. Power & Startup")).toBe(true);
    await expect.poll(() => caretHeading(page)).toBe("2. Power & Startup");
  });

  test("a file.md#heading link opens the file at the heading", async ({
    page,
  }) => {
    await bootWorkspace(page, "heading-links-other-file");
    await openFileInTree(page, "guide.md");
    await expect(page.locator(".ProseMirror").first()).toBeVisible();

    await followLink(page, "Other setup", /^Open in new tab$/);

    await expect(
      page.locator(".ProseMirror h1", { hasText: "Other" }),
    ).toBeVisible();
    await expect.poll(() => nearTop(page, "Second part")).toBe(true);
    await expect.poll(() => caretHeading(page)).toBe("Second part");
  });

  test("Mod+click follows a link outright", async ({ page }) => {
    await bootWorkspace(page, "heading-links-mod-click");
    await openFileInTree(page, "guide.md");
    await expect(page.locator(".ProseMirror").first()).toBeVisible();

    await page
      .locator(".ProseMirror a", { hasText: "Power & Startup" })
      .click({ modifiers: ["ControlOrMeta"] });

    await expect.poll(() => nearTop(page, "2. Power & Startup")).toBe(true);
    await expect.poll(() => caretHeading(page)).toBe("2. Power & Startup");
    // Followed, not selected: ProseMirror's Mod+click block selection never ran.
    expect(
      await page.evaluate(() => window.getSelection()?.isCollapsed),
    ).toBe(true);
  });

  test("links show a pointer while Mod is held", async ({ page }) => {
    await bootWorkspace(page, "heading-links-mod-cursor");
    await openFileInTree(page, "guide.md");
    const link = page.locator(".ProseMirror a", { hasText: "Power & Startup" });
    const cursor = () => link.evaluate((el) => getComputedStyle(el).cursor);
    await page.locator(".ProseMirror h1").click();
    await link.hover();
    expect(await cursor()).not.toBe("pointer");

    await page.keyboard.down("ControlOrMeta");
    await expect.poll(cursor).toBe("pointer");
    await page.keyboard.up("ControlOrMeta");
    await expect.poll(cursor).not.toBe("pointer");
  });
});
