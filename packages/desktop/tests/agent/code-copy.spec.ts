/**
 * A code block in an agent's reply has its own copy button, shown while the
 * pointer is on the block, that puts just the code on the clipboard. The
 * mock's echo quotes the prompt back, so a prompt with a fence in it gets a
 * reply with that code block.
 *
 *   npx playwright test --project=agent tests/agent/code-copy.spec.ts
 */
import { test, expect } from "@playwright/test";
import { setupTestDatabase } from "../setup/test-helpers";
import { sendAndSettle, startMockSession } from "./agent-helpers";

test("a code block in a reply copies its code", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await setupTestDatabase(page, "code-copy");
  await startMockSession(page, "/workspace/code-copy");
  await sendAndSettle(page, "run this:\n```sh\nnpm ci\nnpm test\n```");

  const copy = page.getByRole("button", { name: "Copy code" }).last();
  const block = copy.locator("..");
  await expect(block).toContainText("npm test");
  await expect(copy).toHaveCSS("opacity", "0");
  await block.hover();
  await expect(copy).toHaveCSS("opacity", "1");
  await copy.click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("npm ci\nnpm test");
  // The check, then the copy glyph again.
  await expect(copy.locator('[data-glyph="check"]')).toBeVisible();
  await expect(copy.locator('[data-glyph="copy"]')).toBeVisible({ timeout: 5_000 });
});
