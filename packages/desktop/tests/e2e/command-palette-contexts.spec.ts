/**
 * MET-10: the command palette leads with what the tab in front and the
 * workspace offer, the same actions their right-click menus hold, each
 * named after its context ("notes.md › Rename").
 */
import { test, expect } from "@playwright/test";
import {
  openWorkspace,
  seedTestFiles,
  setupTestDatabase,
  waitForFileTree,
} from "../setup/test-helpers";

const WS = "/workspace/palette-contexts";

test("the palette renames the file in front through the tree @smoke", async ({
  page,
}) => {
  await setupTestDatabase(page, "palette-contexts");
  await openWorkspace(page, WS);
  await seedTestFiles(page, [
    { path: `${WS}/notes.md`, content: "Notes.\n", type: "file" },
  ]);
  await page.reload();
  await waitForFileTree(page, "notes.md");
  await page.getByRole("treeitem", { name: "notes.md" }).first().click();
  // Its markdown is the open document's.
  await expect(page.locator(".ProseMirror")).toContainText("Notes.");

  // The e2e page claims Windows, so Mod is Control.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog");
  const items = palette.locator("[cmdk-item]");
  await expect(items.nth(0)).toHaveText("notes.md ›Copy path");
  await expect(items.nth(1)).toHaveText("notes.md ›Copy markdown");
  await expect(items.nth(2)).toHaveText("notes.md ›Rename");
  await expect(
    palette.locator("[cmdk-item]", { hasText: "palette-contexts" }).first(),
  ).toHaveText("palette-contexts ›Close workspace");

  // Searchable by context and action together.
  await page.keyboard.type("notes ren");
  await expect(palette.locator("[cmdk-item]").first()).toHaveText(
    "notes.md ›Rename",
  );
  await page.keyboard.press("Enter");

  // The tree's own inline rename, focused, as its right-click menu starts it.
  await expect(palette).toHaveCount(0);
  const input = page.locator("[data-item-rename-input]");
  await expect(input).toBeFocused();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("renamed.md");
  await page.keyboard.press("Enter");
  await waitForFileTree(page, "renamed.md");
});

test("the palette deletes the file in front after the tree's confirmation", async ({
  page,
}) => {
  await setupTestDatabase(page, "palette-contexts-delete");
  await openWorkspace(page, WS);
  await seedTestFiles(page, [
    { path: `${WS}/notes.md`, content: "Notes.\n", type: "file" },
  ]);
  await page.reload();
  await waitForFileTree(page, "notes.md");
  await page.getByRole("treeitem", { name: "notes.md" }).first().click();

  await page.keyboard.press("Control+k");
  await page
    .getByRole("dialog")
    .locator("[cmdk-item]", { hasText: "notes.md ›Delete" })
    .click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText('Delete "notes.md"?');
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("treeitem", { name: "notes.md" })).toHaveCount(0);
});
