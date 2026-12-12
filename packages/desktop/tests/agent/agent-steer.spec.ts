/**
 * Steering (MET-311): a message sent while a turn runs goes into that turn
 * on a harness that steers, and waits for its own turn on one that
 * doesn't. The controls are the same either way. The mock steers the way
 * claude-agent-acp does (the `steerable` scenario).
 *
 *   npx playwright test --project=agent tests/agent/agent-steer.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestDatabase } from "../setup/test-helpers";
import {
  collectionStats,
  composer,
  composerButton,
  entries,
  sendPrompt,
  startMockSession,
  waitForIdle,
  waitForRunning,
} from "./agent-helpers";

async function steerableSession(page: Page, name: string, steering: boolean) {
  await setupTestDatabase(page, name);
  await startMockSession(page, `/workspace/${name}`, undefined, undefined, {
    scenario: "steerable",
    options: { chunks: 3, delayMs: 150, waitMs: steering ? 20_000 : 1_500 },
    steering,
  });
}

/** Send a message mid-turn the way a user does: type, see Send, ⏎. */
async function sendMidTurn(page: Page, text: string) {
  await composer(page).fill(text);
  await expect(composerButton(page, "send")).toBeEnabled();
  await composer(page).press("Enter");
}

const queuedBadge = (page: Page) =>
  page.getByRole("button", { name: "Remove from queue" });

test("on a harness that steers, a message sent mid-turn joins the running turn", async ({
  page,
}) => {
  await steerableSession(page, "steer-on", true);
  await sendPrompt(page, "start working");
  await waitForRunning(page);
  await expect(entries(page, "assistant").first()).toContainText("Working on part");

  await sendMidTurn(page, "turn left");
  await expect(entries(page, "user").last()).toHaveText(/turn left/);
  await expect(queuedBadge(page)).toHaveCount(0);

  await waitForIdle(page, 30_000);
  await expect(entries(page, "assistant").last()).toContainText("Steered: turn left");
  // One turn: the message went into it, not after it.
  expect((await collectionStats(page)).turns).toBe(1);
});

test("on a harness that doesn't steer, the same send queues as before", async ({
  page,
}) => {
  await steerableSession(page, "steer-off", false);
  await sendPrompt(page, "start working");
  await waitForRunning(page);

  await sendMidTurn(page, "turn left");
  await expect(queuedBadge(page)).toBeVisible();

  await expect
    .poll(async () => (await collectionStats(page)).settledTurns, { timeout: 30_000 })
    .toBe(2);
  await expect(queuedBadge(page)).toHaveCount(0);
  await expect(page.getByText("Steered:")).toHaveCount(0);
});
