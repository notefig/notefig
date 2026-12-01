/**
 * Right-click menus switch as the system's do: with one open, a right-click
 * on another row opens that row's menu in the same gesture, and only it.
 * The file tree is one trigger for all its rows, so the row comes from the
 * click; a modal menu would block the second click and only close itself.
 */
import { test, expect } from "@playwright/test";
import { openWorkspace, seedTestFiles, setupTestDatabase, waitForFileTree } from "../setup/test-helpers";

const WS = "/workspace/context-menu";

test("a right-click on another row switches to its menu in one click @smoke", async ({ page }) => {
  await setupTestDatabase(page, "context-menu");
  await openWorkspace(page, WS);
  await seedTestFiles(page, [
    { path: `${WS}/notes.md`, content: "Notes.\n", type: "file" },
    { path: `${WS}/docs`, content: "", type: "directory" },
  ]);
  await page.reload();
  await waitForFileTree(page, "notes.md");
  const menus = page.getByRole("menu");

  await page.getByRole("treeitem", { name: "notes.md" }).first().click({ button: "right" });
  await expect(menus).toHaveCount(1);
  await expect(menus.getByRole("menuitem", { name: "Open in new tab" })).toBeVisible();

  // Straight on to the folder: its menu, and only its.
  await page.getByRole("treeitem", { name: "docs" }).first().click({ button: "right" });
  await expect(menus).toHaveCount(1);
  await expect(menus.getByRole("menuitem", { name: "New File" })).toBeVisible();
  await expect(menus.getByRole("menuitem", { name: "Open in new tab" })).toHaveCount(0);

  // And back, in one click again.
  await page.getByRole("treeitem", { name: "notes.md" }).first().click({ button: "right" });
  await expect(menus).toHaveCount(1);
  await expect(menus.getByRole("menuitem", { name: "Open in new tab" })).toBeVisible();
});
