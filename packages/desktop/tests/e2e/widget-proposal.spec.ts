/**
 * A prompt widget round that ends on a proposal (widget_respond's
 * `proposal` kind, MET-322), end to end: the recording replays through the
 * mock harness, the widget shows the fields the agent filled in, the user
 * edits them, and Accept or Decline goes over the wire as the session's
 * next prompt.
 *
 * The recording streams the call's `fields` stringified, as OpenCode
 * sends a nested argument, so the widget reading them is part of the test.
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

/** A fresh document whose widget shows the recording's proposal. */
async function proposed(page: Page, name: string) {
  await setupTestDatabase(page, `widget-proposal-${name}`);
  const editor = await openDocument(page, `/workspace/widget-proposal-${name}`, "notes.md", DOC);
  const recording = loadRecording("widget-proposal.json");
  await replayRecording(page, recording);
  const widget = await summonWidget(page, editor);
  await sendWidgetPrompt(page, widget, promptTextOf(recording, 0));
  await expect(face(widget)).toHaveAttribute("data-blob-phase", "needs-answer", {
    timeout: 30_000,
  });
  await expect(face(widget)).toHaveAttribute("data-blob-response", "proposal");
  return { editor, widget };
}

const face = (widget: Locator) => widget.locator("[data-blob-phase]");
const field = (widget: Locator, label: string) =>
  widget.locator(`[data-proposal-field="${label}"]`);
const answer = (widget: Locator, which: "accept" | "decline") =>
  widget.locator(`[data-proposal-answer="${which}"]`);

/** The answer went out as the next prompt, and the round settled on the
 *  recording's reply. */
async function sentAnswer(page: Page, widget: Locator): Promise<string> {
  await expect(face(widget)).toHaveAttribute("data-blob-response", "answer", {
    timeout: 30_000,
  });
  await expect(widget.locator("[data-proposal]")).toHaveCount(0);
  expect((await collectionStats(page)).turns).toBe(2);
  const { prompt } = await lastWirePrompt(page);
  return prompt.find((block) => block.type === "text")?.text ?? "";
}

test.describe("prompt widget proposals", () => {
  test.beforeEach(({ headless }) => {
    test.setTimeout(headless ? 90_000 : 0);
  });

  test("shows each field in its control, takes edits, and sends the values on Accept @smoke", async ({
    page,
  }) => {
    const { widget } = await proposed(page, "accept");
    await expect(widget).toContainText("New Linear ticket");
    await expect(widget).toContainText("Accepting creates it in Linear, team MET.");
    // The description's markdown reads rendered.
    await expect(field(widget, "Description").locator("strong")).toHaveText("proposal");
    await expect(field(widget, "Priority").getByRole("radio", { checked: true })).toHaveText(
      "Medium",
    );
    await expect(widget.locator("[data-prompt-draft]")).toHaveAttribute(
      "data-placeholder",
      "Add a note, or hold right Ctrl to talk…",
    );

    await field(widget, "Title").locator("input").fill("Agent proposals in the widget");
    await field(widget, "Priority").getByRole("radio", { name: "High" }).click();
    await field(widget, "Labels").getByRole("button", { name: "Remove Agents" }).click();
    const tag = field(widget, "Labels").locator("input");
    await tag.fill("Widgets");
    await tag.press("Enter");
    await expect(widget).toContainText("3 edited");
    await expect(widget.locator("[data-proposal-edited]")).toHaveCount(3);

    // A note rides the answer.
    await widget.locator("[data-prompt-draft]").click();
    await page.keyboard.type("Put it in this cycle");
    await answer(widget, "accept").click();

    const sent = await sentAnswer(page, widget);
    expect(sent).toContain("Accepted, with these values:");
    expect(sent).toContain(
      "- Title (edited): Agent proposals in the widget\n  (was: Agent proposals: a form you edit, then accept)",
    );
    expect(sent).toContain("- Priority (edited): High\n  (was: Medium)");
    expect(sent).toContain("- Labels (edited): Feature, Widgets\n  (was: Feature, Agents)");
    expect(sent).toContain("- Estimate: 3 pts");
    expect(sent).toContain("- Description:\n    Add a **proposal** kind");
    expect(sent.endsWith("\n\nPut it in this cycle")).toBe(true);
    await expect(widget).toContainText("Created MET-341");
  });

  test("Reset puts the agent's values back; Decline sends no values", async ({ page }) => {
    const { widget } = await proposed(page, "decline");
    const estimate = field(widget, "Estimate").locator("input");
    await estimate.fill("8");
    await expect(widget).toContainText("1 edited");
    await widget.getByRole("button", { name: "Reset" }).click();
    await expect(estimate).toHaveValue("3");
    await expect(widget.locator("[data-proposal-edited]")).toHaveCount(0);

    await answer(widget, "decline").click();
    expect(await sentAnswer(page, widget)).toBe("Declined.");
  });

  test("⌘/Ctrl+Enter in a field accepts, and an opened description edits as markdown", async ({
    page,
  }) => {
    const { widget } = await proposed(page, "keys");
    await field(widget, "Description").getByRole("button").click();
    const source = field(widget, "Description").locator("textarea");
    await expect(source).toBeFocused();
    await source.press("Control+End");
    await source.pressSequentially("\n- and keys");
    await source.press("Control+Enter");
    const sent = await sentAnswer(page, widget);
    expect(sent).toContain("- Description (edited):");
    expect(sent).toContain("    - and keys");
  });
});
