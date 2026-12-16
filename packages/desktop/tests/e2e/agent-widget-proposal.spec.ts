/**
 * A widget an agent places in the document (MET-322), end to end: the
 * recording's agent calls the real `place_widget` tool, the proposal shows
 * in the open document, the user edits it, and Accept or Decline goes to
 * the placing session as its next prompt, naming the widget. What the user
 * did is written into the widget's comment in the file.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";
import { setupTestDatabase } from "../setup/test-helpers";
import {
  collectionStats,
  lastWirePrompt,
  loadRecording,
  openDocument,
  promptTextOf,
  replayRecording,
  sendWidgetPrompt,
  summonWidget,
} from "../agent/agent-helpers";

const DOC = "# Plans\n\npara one\n\npara two\n";

/** A document the recording's agent placed its proposal in. */
async function placed(page: Page, name: string) {
  const workspace = `/workspace/agent-widget-${name}`;
  await setupTestDatabase(page, `agent-widget-${name}`);
  const editor = await openDocument(page, workspace, "notes.md", DOC);
  const recording = loadRecording("widget-proposal.json");
  await replayRecording(page, recording);
  const prompt = await summonWidget(page, editor);
  await sendWidgetPrompt(page, prompt, promptTextOf(recording, 0));
  const proposal = editor.locator('[data-agent-widget-kind="proposal"]');
  await expect(proposal).toBeVisible({ timeout: 30_000 });
  return { editor, proposal, file: `${workspace}/notes.md` };
}

const field = (proposal: Locator, label: string) => proposal.locator(`[data-proposal-field="${label}"]`);
const answer = (proposal: Locator, which: "accept" | "decline") =>
  proposal.locator(`[data-proposal-answer="${which}"]`);

/** The file as it is on disk. */
async function fileText(page: Page, path: string): Promise<string> {
  return page.evaluate(async (path) => {
    const result = await (window as any).__notefigCore.platform.fs.readFiles([path]);
    return result.succeeded[0]?.content ?? "";
  }, path);
}

/** The reply went to the session as its next prompt. */
async function sentReply(page: Page): Promise<string> {
  await expect.poll(async () => (await collectionStats(page)).turns, { timeout: 30_000 }).toBe(2);
  const { prompt } = await lastWirePrompt(page);
  return prompt.find((block) => block.type === "text")?.text ?? "";
}

test.describe("agent widgets: proposal", () => {
  test.beforeEach(({ headless }) => {
    test.setTimeout(headless ? 90_000 : 0);
  });

  test("the agent places it in the file, the user edits and accepts, the session hears the values @smoke", async ({
    page,
  }) => {
    const { editor, proposal, file } = await placed(page, "accept");
    // Placed after the paragraph the agent named, and saved in the file.
    // (The heading, the prompt widget the turn came from, then the paragraph.)
    await expect(editor.locator("> *").nth(2)).toHaveText("para one");
    await expect(editor.locator("> *").nth(3).locator("[data-agent-widget-kind]")).toHaveAttribute(
      "data-agent-widget-kind",
      "proposal",
    );
    await expect.poll(() => fileText(page, file)).toContain('<!-- notefig:widget kind="proposal"');

    await expect(proposal).toContainText("New Linear ticket");
    await expect(proposal).toContainText("Accepting creates it in Linear, team MET.");
    await expect(field(proposal, "Description").locator("strong")).toHaveText("proposal");

    await field(proposal, "Priority").getByRole("radio", { name: "High" }).click();
    await field(proposal, "Labels").locator("input").fill("Design");
    await field(proposal, "Labels").locator("input").press("Enter");
    await expect(field(proposal, "Priority")).toHaveAttribute("data-proposal-edited", "true");
    await expect(proposal).toContainText("2 edited");
    // The edits are the file's, as they're made.
    await expect.poll(() => fileText(page, file)).toContain('"High"');

    await answer(proposal, "accept").click();
    const reply = await sentReply(page);
    expect(reply).toMatch(/^\[Widget proposal w_[a-z0-9]+ "New Linear ticket" in notes\.md\]\n\n/);
    expect(reply).toContain("Accepted, with these values:");
    expect(reply).toContain("- Priority (edited): High\n  (was: Medium)");
    expect(reply).toContain("- Labels (edited): Feature, Agents, Design");

    await expect(proposal.locator('[data-proposal="accepted"]')).toBeVisible();
    await expect(proposal).toContainText("Accepted with 2 edits");
    await expect.poll(() => fileText(page, file)).toContain('"decision": "accepted"');

    // Answered stays answered: the file says so.
    await page.reload();
    await expect(page.locator('[data-agent-widget-kind="proposal"] [data-proposal="accepted"]')).toBeVisible({
      timeout: 15_000,
    });
  });

  test("Reset puts the agent's values back; Decline sends only that, with the note", async ({ page }) => {
    const { proposal } = await placed(page, "decline");
    await field(proposal, "Title").locator("textarea").fill("Something else");
    await expect(proposal).toContainText("1 edited");
    await proposal.getByRole("button", { name: "Reset" }).click();
    await expect(field(proposal, "Title").locator("textarea")).toHaveValue(
      "Agent widgets: one registry, one node, one tool",
    );

    await proposal.getByPlaceholder("Note for the agent…").fill("Not yet");
    await answer(proposal, "decline").click();
    const reply = await sentReply(page);
    expect(reply.endsWith("\n\nDeclined.\n\nNot yet")).toBe(true);
    await expect(proposal.locator('[data-proposal="declined"]')).toBeVisible();
    await expect(proposal).toContainText("Not yet");
  });

  test("⌘/Ctrl+Enter in a field accepts", async ({ page }) => {
    const { proposal } = await placed(page, "chord");
    await field(proposal, "Title").locator("textarea").click();
    await page.keyboard.press("Control+Enter");
    expect(await sentReply(page)).toContain("Accepted, with these values:");
  });
});
