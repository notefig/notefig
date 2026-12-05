/**
 * The sidebar opens with its width tween, even onto a view whose first
 * render is slow (Everything: places, the day's usage). It mounts at 0 and
 * widens once that has painted; widened in the same paint as the mount,
 * it would jump open.
 */
import { test, expect } from "@playwright/test";
import { openWorkspace, seedTestFiles, setupTestDatabase, waitForFileTree } from "../setup/test-helpers";

const WS = "/workspace/sidebar-tween";

test("the sidebar tweens open onto the Everything view", async ({ page }) => {
  await setupTestDatabase(page, "sidebar-tween");
  await openWorkspace(page, WS);
  await seedTestFiles(page, [{ path: `${WS}/notes.md`, content: "Notes.\n", type: "file" }]);
  await page.reload();
  await waitForFileTree(page, "notes.md");
  await page.getByRole("treeitem", { name: "notes.md" }).first().click();
  await page.getByRole("button", { name: "Everything", exact: true }).click();
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator("[data-sidebar]")).toHaveCount(0);
  const widths = await page.evaluate(async () => {
    const out: number[] = [];
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true }));
    const start = performance.now();
    while (performance.now() - start < 400) {
      await new Promise((r) => requestAnimationFrame(r));
      const el = document.querySelector("[data-sidebar]") as HTMLElement | null;
      out.push(el ? Math.round(el.getBoundingClientRect().width) : -1);
    }
    return out;
  });
  // Frames between closed and open: the width moved through them.
  const mids = widths.filter((w) => w > 0 && w < Math.max(...widths));
  expect(mids.length).toBeGreaterThan(2);
});
