/**
 * The pinned session (MET-327): the session you last talked to in a
 * document is pinned there, and its widget follows you as you scroll —
 * stuck to the pane's edge, folded to its heading row, with a dashed seat
 * where it lives. Back glides to the seat. A `/` while a session is pinned
 * goes to it; the earlier card stays until the user dismisses it.
 *
 *   npx playwright test --project=agent tests/agent/widget-pin.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestDatabase } from "../setup/test-helpers";
import { openDocument, sendWidgetPrompt, summonWidget, widgets } from "./agent-helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

// A heading above the widget: its bottom margin is larger than the card's
// top one, the case that once read a card at rest as away from its seat.
const LONG_DOC = "# Notes\n\n" + Array.from({ length: 80 }, (_, i) => `paragraph ${i + 1}`).join("\n\n") + "\n";

/** Every turn answers after a short think, and ends. */
async function scriptReplies(page: Page, think = 400) {
  await page.evaluate((think) => {
    const mock = (window as any).__mockAgent;
    mock.register("shortReply", () => async (ctx: any) => {
      await ctx.sleep(think);
      ctx.emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Noted." } });
      return { stopReason: "end_turn" };
    });
    mock.configure({ scenario: "shortReply" });
  }, think);
}

function pinned(page: Page) {
  return page.locator(".ProseMirror [data-prompt-pinned]").locator("visible=true");
}

/** Scroll the editor's pane to its end. */
async function scrollToEnd(page: Page) {
  await page.evaluate(() => {
    const editor = [...document.querySelectorAll<HTMLElement>(".ProseMirror")].find(
      (el) => el.offsetParent !== null,
    )!;
    let scroller: HTMLElement | null = editor.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    scroller!.scrollTop = scroller!.scrollHeight;
  });
}

test.describe("pinned session", () => {
  test.setTimeout(90_000);

  test("stuck to the bottom, it folds to a closed strip clear of the status bar", async ({ page }) => {
    const workspacePath = "/workspace/widget-pin-bottom";
    await setupTestDatabase(page, "widget-pin-bottom");
    // Headings first: the widget is summoned at the first paragraph, below
    // the fold.
    const doc =
      Array.from({ length: 40 }, (_, i) => `## heading ${i + 1}`).join("\n\n") + "\n\nparagraph\n";
    const editor = await openDocument(page, workspacePath, "notes.md", doc);
    await scriptReplies(page);
    const widget = await summonWidget(page, editor);
    await sendWidgetPrompt(page, widget, "remember this");
    await expect(widget).toContainText("Noted.", { timeout: 30_000 });

    await editor.getByText("heading 1", { exact: true }).scrollIntoViewIfNeeded();
    await expect(pinned(page)).toHaveAttribute("data-stuck", "bottom");
    // Folded to its heading row, its whole box shows — the bottom corner
    // too, which the status bar would cover at the pane's edge.
    const shown = await pinned(page).evaluate((el) => {
      const fold = parseFloat((el as HTMLElement).style.getPropertyValue("--seat-fold"));
      const box = el.querySelector("[data-seat-card]")!.getBoundingClientRect();
      const bottom = box.bottom - fold;
      const at = (x: number) => document.elementFromPoint(x, bottom - 2)?.closest("[data-prompt-pinned]") === el;
      // Inside the rounded corners: hit testing follows the clip.
      return { fold, corners: [at(box.left + 20), at(box.right - 20)] };
    });
    expect(shown.fold).toBeGreaterThan(0);
    expect(shown.corners).toEqual([true, true]);
  });

  test("the widget you talked to follows you, folded, and goes back to its seat", async ({
    page,
  }) => {
    const workspacePath = "/workspace/widget-pin";
    await setupTestDatabase(page, "widget-pin");
    const editor = await openDocument(page, workspacePath, "notes.md", LONG_DOC);
    await scriptReplies(page);
    const widget = await summonWidget(page, editor);
    await sendWidgetPrompt(page, widget, "remember this");
    await expect(widget).toContainText("Noted.", { timeout: 30_000 });

    // Talking to it pinned it; in its seat, it isn't stuck, and its seat's
    // outline is drawn around it.
    await expect(pinned(page)).toHaveCount(1);
    await expect(pinned(page)).not.toHaveAttribute("data-stuck", /.*/);
    await expect(pinned(page).getByRole("button", { name: "Back to where it lives" })).toBeHidden();
    // The outline keeps the same gap from the card on every side.
    const gaps = await pinned(page).evaluate((el) => {
      const box = el.querySelector("[data-seat-card]")!.getBoundingClientRect();
      const seat = el.previousElementSibling!;
      const at = seat.getBoundingClientRect();
      const before = getComputedStyle(seat, "::before");
      const top = at.top + parseFloat(before.top);
      const left = at.left + parseFloat(before.left);
      const right = at.right - parseFloat(before.right);
      return [
        box.top - top,
        top + parseFloat(before.height) - box.bottom,
        box.left - left,
        right - box.right,
      ];
    });
    for (const gap of gaps) expect(Math.abs(gap - 5)).toBeLessThan(1);
    if (process.env.PIN_SHOTS) await page.screenshot({ path: `${process.env.PIN_SHOTS}/rest.png` });

    // Scrolled away, it sticks to the top, folded to its heading row, and
    // its seat shows where it lives.
    await scrollToEnd(page);
    await expect(pinned(page)).toHaveAttribute("data-stuck", "top");
    // Folded to its heading row: the clip follows how far the seat went.
    const fold = await pinned(page).evaluate((el) =>
      parseFloat((el as HTMLElement).style.getPropertyValue("--seat-fold")),
    );
    expect(fold).toBeGreaterThan(0);
    if (process.env.PIN_SHOTS) await page.screenshot({ path: `${process.env.PIN_SHOTS}/stuck.png` });
    const back = pinned(page).getByRole("button", { name: "Back to where it lives" });
    await expect(back).toBeVisible();
    // Away, it keeps only the way back and its session's tag.
    await expect(pinned(page).getByRole("button", { name: "Unpin", exact: true })).toBeHidden();
    await expect(pinned(page).getByRole("button", { name: "Copy message" })).toBeHidden();

    // Back glides to the seat, and it settles in.
    await back.click();
    await expect(pinned(page)).not.toHaveAttribute("data-stuck", /.*/, { timeout: 5_000 });
    await expect(editor.getByText("paragraph 1", { exact: true })).toBeInViewport();

    // ⌥P from the text below it unpins its session, and pins it again.
    await editor.getByText("paragraph 2", { exact: true }).click();
    await page.keyboard.press("Alt+KeyP");
    await expect(pinned(page)).toHaveCount(0);
    await page.keyboard.press("Alt+KeyP");
    await expect(pinned(page)).toHaveCount(1);

    // So does its pin button; pinned again, it follows the reader again.
    await widget.getByRole("button", { name: "Unpin", exact: true }).click();
    await expect(pinned(page)).toHaveCount(0);
    await scrollToEnd(page);
    await expect(widget).not.toBeInViewport();
    await widget.evaluate((el) => el.scrollIntoView());
    await widget.getByRole("button", { name: "Pin this session" }).click();
    await expect(pinned(page)).toHaveCount(1);
    await scrollToEnd(page);
    await expect(pinned(page)).toHaveAttribute("data-stuck", "top");
    await expect(widget).toBeInViewport();
  });

  test("a / sent while a session is pinned goes to it; the earlier card stays, and a reply there makes it the active one", async ({
    page,
  }) => {
    const workspacePath = "/workspace/widget-pin-slash";
    await setupTestDatabase(page, "widget-pin-slash");
    const editor = await openDocument(page, workspacePath, "notes.md", LONG_DOC);
    await scriptReplies(page);
    const first = await summonWidget(page, editor);
    await sendWidgetPrompt(page, first, "first ask");
    await expect(first).toContainText("Noted.", { timeout: 30_000 });
    const firstId = await first.getAttribute("data-blob-id");

    // Further down, a new "/" — aimed at the pinned session.
    await scrollToEnd(page);
    await editor.getByText("paragraph 80", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.keyboard.type("second ask");
    await page.keyboard.press("Enter");

    // Both cards stay; the new one is the session's pinned card.
    const second = widgets(page).nth(1);
    await expect(second).toContainText("Noted.", { timeout: 30_000 });
    await expect(widgets(page)).toHaveCount(2);
    await expect(pinned(page)).toHaveCount(1);
    await expect(pinned(page).locator("[data-blob-id]")).not.toHaveAttribute("data-blob-id", firstId!);

    // The earlier card keeps its answer but takes no reply: only the
    // session's latest card does.
    const draft = (card: ReturnType<typeof widgets>) =>
      card.locator('[data-type="prompt-draft"]').locator("visible=true");
    await expect(draft(widgets(page).first())).toHaveCount(0);
    await expect(widgets(page).first()).toContainText("Noted.");
    await expect(draft(second)).toHaveCount(1);

    // Replying to the earlier card: "Reply" opens its draft there, and the
    // send makes it the session's active, pinned card; the newer one goes
    // quiet.
    await widgets(page).first().getByRole("button", { name: "Reply", exact: true }).click();
    await expect(draft(widgets(page).first())).toHaveCount(1);
    await page.keyboard.type("about the first answer");
    await page.keyboard.press("Enter");
    // Once the send has gone through the agent.
    await expect(pinned(page).locator("[data-blob-id]")).toHaveAttribute("data-blob-id", firstId!, {
      timeout: 30_000,
    });
    await expect(widgets(page).first()).toContainText("Noted.", { timeout: 30_000 });
    await expect(draft(second)).toHaveCount(0);

    // The earlier card goes only when the user dismisses it.
    await second.getByRole("button", { name: "Dismiss" }).click();
    await expect(widgets(page)).toHaveCount(1);
    await expect(pinned(page)).toHaveCount(1);
  });

  test("Tab aims a new / away from the pinned session", async ({ page }) => {
    const workspacePath = "/workspace/widget-pin-tab";
    await setupTestDatabase(page, "widget-pin-tab");
    const editor = await openDocument(page, workspacePath, "notes.md", LONG_DOC);
    await scriptReplies(page);
    const first = await summonWidget(page, editor);
    await sendWidgetPrompt(page, first, "first ask");
    await expect(first).toContainText("Noted.", { timeout: 30_000 });

    await editor.getByText("paragraph 5", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.keyboard.press("Tab");
    await page.keyboard.type("elsewhere");
    await page.keyboard.press("Enter");

    // Not the pinned session's: both widgets stay.
    await expect(widgets(page)).toHaveCount(2);
    await expect(widgets(page).nth(1)).toContainText("Noted.", { timeout: 30_000 });
    await expect(widgets(page)).toHaveCount(2);
  });

  test("a / queued on the pinned session while it works becomes the pinned card", async ({
    page,
  }) => {
    const workspacePath = "/workspace/widget-pin-queue";
    await setupTestDatabase(page, "widget-pin-queue");
    const editor = await openDocument(page, workspacePath, "notes.md", LONG_DOC);
    await scriptReplies(page, 4_000);
    const first = await summonWidget(page, editor);
    await sendWidgetPrompt(page, first, "first ask");
    await expect(first.locator("[data-blob-phase]")).toHaveAttribute("data-blob-phase", "running", {
      timeout: 15_000,
    });
    const firstId = await first.getAttribute("data-blob-id");

    // Mid-turn, a second ask from further down queues behind the first.
    await editor.getByText("paragraph 6", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await page.keyboard.type("second ask");
    await page.keyboard.press("Enter");

    await expect(widgets(page)).toHaveCount(2);
    await expect(pinned(page)).toHaveCount(1);
    await expect(pinned(page).locator("[data-blob-id]")).not.toHaveAttribute(
      "data-blob-id",
      firstId!,
    );
    await expect(widgets(page).nth(1)).toContainText("Noted.", { timeout: 30_000 });
    await expect(pinned(page).locator("[data-blob-id]")).not.toHaveAttribute(
      "data-blob-id",
      firstId!,
    );
  });
});
