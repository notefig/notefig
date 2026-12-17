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

/** Polls whether the focus is in `selector`, inside the widget. */
const focusIn = (proposal: Locator) => (selector: string) =>
  expect.poll(() =>
    proposal.evaluate(
      (root, selector) => document.activeElement?.closest(selector) !== null && root.contains(document.activeElement),
      selector,
    ),
  );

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
    // The edits are the file's, as they're made.
    await expect.poll(() => fileText(page, file)).toContain('"High"');

    await answer(proposal, "accept").click();
    const reply = await sentReply(page);
    expect(reply).toMatch(/^\[Widget proposal w_[a-z0-9]+ "New Linear ticket" in notes\.md\]\n\n/);
    expect(reply).toContain("Accepted, with these values:");
    expect(reply).toContain("- Priority (edited): High\n  (was: Medium)");
    expect(reply).toContain("- Labels (edited): Feature, Agents, Design");

    await expect(proposal.locator('[data-proposal="accepted"]')).toBeVisible();
    await expect.poll(() => fileText(page, file)).toContain('"decision": "accepted"');
    // The widget follows the turn its reply started, as a prompt widget
    // follows its round: the file names it, and once done the agent's
    // answer shows as the prompt widget's done face shows it.
    await expect.poll(() => fileText(page, file)).toMatch(/task="task_[^"]+" turn="[^"]+"/);
    await expect(proposal.locator('[data-reply-status="completed"]')).toContainText("Created MET-341 with priority High.", {
      timeout: 15_000,
    });
    await expect(proposal.locator("[data-agent-widget-reply]")).toHaveAttribute("placeholder", "Reply…");

    // Answered stays answered: the file says so. The agent's answer comes
    // back from the round's record, as a prompt widget's does.
    await page.reload();
    const reloaded = page.locator('[data-agent-widget-kind="proposal"]');
    await expect(reloaded.locator('[data-proposal="accepted"]')).toBeVisible({ timeout: 15_000 });
    await expect(reloaded.locator('[data-reply-status="completed"]')).toContainText("Created MET-341 with priority High.");
  });

  test("Decline sends only that, with the reply row's note", async ({ page }) => {
    const { proposal } = await placed(page, "decline");
    await proposal.getByPlaceholder("Note for the agent…").fill("Not yet");
    await answer(proposal, "decline").click();
    const reply = await sentReply(page);
    expect(reply.endsWith("\n\nDeclined.\n\nNot yet")).toBe(true);
    await expect(proposal.locator('[data-proposal="declined"]')).toBeVisible();
    await expect(proposal).not.toContainText("Not yet");
  });

  test("the arrows take the caret into its fields, through them, and out", async ({ page }) => {
    const { editor, proposal } = await placed(page, "caret");
    const focused = focusIn(proposal);
    // From the end of the line above: into the first field.
    await editor.getByText("para one").click();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowDown");
    await focused('[data-proposal-field="Title"]').toBe(true);
    // A text is walked line by line first (the caret lands at its start;
    // it may wrap), then on to the next field: the scale's step.
    await expect
      .poll(async () => {
        await page.keyboard.press("ArrowDown");
        return proposal.evaluate(() => document.activeElement?.closest('[data-proposal-field="Priority"]') !== null);
      })
      .toBe(true);
    await page.keyboard.press("ArrowDown");
    await focused('[data-proposal-field="Labels"]').toBe(true);
    await page.keyboard.press("ArrowDown");
    await focused('[data-proposal-field="Estimate"]').toBe(true);
    // The markdown field is edited as it reads: the arrows walk its lines
    // (a paragraph, two list items) before going on to the reply row.
    await page.keyboard.press("ArrowDown");
    await focused('[data-proposal-field="Description"]').toBe(true);
    // Each line once the caret is on it: a key pressed before the field has
    // placed it would count from wherever it was.
    const caretLine = () =>
      page.evaluate(() => {
        const node = window.getSelection()?.anchorNode;
        const element = node instanceof Element ? node : node?.parentElement;
        return element?.closest("li, p")?.textContent ?? null;
      });
    await expect.poll(caretLine).toContain("Agents place a");
    await page.keyboard.press("ArrowDown");
    await expect.poll(caretLine).toBe("the user edits it");
    await page.keyboard.press("ArrowDown");
    await expect.poll(caretLine).toBe("Accept sends it back");
    await page.keyboard.type("!");
    await expect(field(proposal, "Description").locator("li").nth(1)).toHaveText("!Accept sends it back");
    // The answers are a stop of their own, the keys landing on Accept.
    await page.keyboard.press("ArrowDown");
    await focused('[data-proposal-answer="accept"]').toBe(true);
    await page.keyboard.press("ArrowDown");
    await focused("[data-agent-widget-reply]").toBe(true);
    // Escape: the widget selected as a block, the keys on it; Enter goes back in.
    await page.keyboard.press("Escape");
    await expect(editor.locator(".node-agentWidgetProposal")).toHaveAttribute("data-widget-selected", "");
    await page.keyboard.press("Enter");
    await focused('[data-proposal-field="Title"]').toBe(true);
    // Up from the first field's start: back in the document.
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains("ProseMirror"))).toBe(true);
    await page.keyboard.type("!");
    await expect(editor.locator("> *").nth(2)).toHaveText("para one!");
    // From the line below, ArrowUp goes in just as ArrowDown did from above:
    // into its last stop, the reply row.
    await editor.getByText("para two").click();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowUp");
    await focused("[data-agent-widget-reply]").toBe(true);
  });

  test("ArrowLeft/Right go between a field's chips; Backspace takes a tag off; Enter picks a step or an answer", async ({
    page,
  }) => {
    const { proposal } = await placed(page, "across");
    const focused = focusIn(proposal);
    // Into the scale: on the picked step. The arrows move the keys, Enter picks.
    await field(proposal, "Title").locator("textarea").focus();
    await field(proposal, "Title").locator("textarea").evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length));
    await page.keyboard.press("ArrowDown");
    await focused('[data-proposal-step="Medium"]').toBe(true);
    await page.keyboard.press("ArrowRight");
    await focused('[data-proposal-step="High"]').toBe(true);
    await expect(proposal.locator('[data-proposal-step="Medium"]')).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Enter");
    await expect(proposal.locator('[data-proposal-step="High"]')).toHaveAttribute("aria-checked", "true");
    // Into the tags: the input that takes a new one, not a chip's ×.
    await page.keyboard.press("ArrowDown");
    await focused('[data-proposal-field="Labels"] input').toBe(true);
    await page.keyboard.press("ArrowLeft");
    await focused('[data-proposal-tag="Agents"]').toBe(true);
    await page.keyboard.press("ArrowLeft");
    await focused('[data-proposal-tag="Feature"]').toBe(true);
    await page.keyboard.press("Backspace");
    await expect(proposal.locator("[data-proposal-tag]")).toHaveCount(1);
    await focused('[data-proposal-tag="Agents"]').toBe(true);
    await page.keyboard.press("ArrowRight");
    await focused('[data-proposal-field="Labels"] input').toBe(true);
    // The answers: from Accept, ArrowLeft to Decline.
    await proposal.locator('[data-proposal-answer="accept"]').focus();
    await page.keyboard.press("ArrowLeft");
    await focused('[data-proposal-answer="decline"]').toBe(true);
    await page.keyboard.press("ArrowRight");
    await focused('[data-proposal-answer="accept"]').toBe(true);
  });

  test("no gap cursor beside it: right under a prompt widget, its draft and the widget's fields pass the caret between them", async ({
    page,
  }) => {
    const { editor, proposal } = await placed(page, "gap");
    const focused = focusIn(proposal);
    const gaps = editor.locator(".ProseMirror-gapcursor");
    // Right below the prompt widget: the paragraph between them gone.
    await editor.evaluate((el: any) => {
      let range: [number, number] | null = null;
      el.editor.state.doc.forEach((node: any, offset: number) => {
        if (!range && node.type.name === "paragraph") range = [offset, offset + node.nodeSize];
      });
      el.editor.commands.deleteRange({ from: range![0], to: range![1] });
    });
    await expect(editor.locator("> *").nth(1)).toHaveClass(/node-aiPrompt/);
    await expect(editor.locator("> *").nth(2)).toHaveClass(/node-agentWidgetProposal/);

    // Up out of the first field: into the prompt widget's draft; down
    // again: back into the first field, with no gap either way.
    const inDraft = () =>
      editor.evaluate((el: any) => {
        const { $from } = el.editor.state.selection;
        return document.activeElement === el && $from.parent.type.name === "promptDraft";
      });
    await field(proposal, "Title").locator("textarea").focus();
    await page.keyboard.press("ArrowUp");
    await expect.poll(inDraft).toBe(true);
    expect(await gaps.count()).toBe(0);
    await page.keyboard.press("ArrowDown");
    await focused('[data-proposal-field="Title"]').toBe(true);
    expect(await gaps.count()).toBe(0);
    // Selected as a block, ArrowUp goes on past it, into the draft: no gap
    // against it.
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowUp");
    await expect.poll(inDraft).toBe(true);
    expect(await gaps.count()).toBe(0);
  });

  test("its reply row is the prompt widget's, to the pixel; its fields show their selection while it is selected", async ({
    page,
  }) => {
    const { editor, proposal } = await placed(page, "look");
    const rowHeight = (selector: string) =>
      page.locator(selector).first().evaluate((el) => el.parentElement!.getBoundingClientRect().height);
    expect(await rowHeight("[data-agent-widget-reply]")).toBe(await rowHeight("[data-prompt-draft]"));

    // Selected as a block (Escape), then Enter back in: the text selected
    // in a field still paints.
    const title = field(proposal, "Title").locator("textarea");
    await title.focus();
    await page.keyboard.press("Escape");
    await expect(editor.locator(".node-agentWidgetProposal")).toHaveAttribute("data-widget-selected", "");
    await expect(editor).toHaveClass(/ProseMirror-hideselection/);
    await title.focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    const [start, end, painted] = await title.evaluate((el: HTMLTextAreaElement) => [
      el.selectionStart,
      el.selectionEnd,
      getComputedStyle(el, "::selection").backgroundColor,
    ]);
    expect(end).toBeGreaterThan(start as number);
    expect(painted).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("⌥ with a digit runs its controls from the reply row or the selected block, the answers on ⌥⇧", async ({ page }) => {
    const { editor, proposal } = await placed(page, "keys");
    const node = editor.locator(".node-agentWidgetProposal");
    const replyRow = proposal.locator("[data-agent-widget-reply]");
    // Its controls are numbered in the order the page shows them, each family on its own.
    const chordOf = (control: string, family: "" | "choice") =>
      proposal.evaluate(
        (scope, [control, family]) => {
          const controls = [...scope.querySelectorAll(`[data-block-control="${family}"]`)];
          return controls.findIndex((each) => each.matches(control)) + 1;
        },
        [control, family] as const,
      );
    // The keys are on it while the caret is in the reply row: the answer's
    // chord sends it, with the note typed there.
    await replyRow.fill("Ship it");
    await expect(proposal).toHaveAttribute("data-control-keys", "");
    await page.keyboard.press(`Alt+Shift+${await chordOf('[data-proposal-answer="accept"]', "choice")}`);
    const reply = await sentReply(page);
    expect(reply).toContain("Accepted, with these values:");
    expect(reply.endsWith("\n\nShip it")).toBe(true);
    await expect(proposal.locator('[data-reply-status="completed"]')).toBeVisible({ timeout: 15_000 });

    // Selected as a block (Escape from the reply row), the chords still run.
    await replyRow.click();
    await page.keyboard.press("Escape");
    await expect(node).toHaveAttribute("data-control-keys", "");
    await page.keyboard.press(`Alt+${await chordOf('[aria-label="Remove"]', "")}`);
    await expect(editor.locator("[data-agent-widget-kind]")).toHaveCount(0);
  });

  test("Enter in the reply row, before answering, accepts: the values, then what was typed", async ({ page }) => {
    const { proposal, file } = await placed(page, "note");
    const replyRow = proposal.locator("[data-agent-widget-reply]");
    await replyRow.fill("Make it urgent first");
    await replyRow.press("Enter");
    const reply = await sentReply(page);
    expect(reply).toMatch(/^\[Widget proposal w_[a-z0-9]+ "New Linear ticket" in notes\.md\]\n\nAccepted, with these values:\n/);
    expect(reply).toMatch(/\n\nMake it urgent first$/);
    // Answered, as by Accept: the form gone, the decision in the file.
    await expect(proposal.locator('[data-proposal="accepted"]')).toBeVisible();
    await expect(answer(proposal, "accept")).toHaveCount(0);
    await expect.poll(() => fileText(page, file)).toContain('"decision": "accepted"');
    expect(await fileText(page, file)).toContain('"note": "Make it urgent first"');
    await expect(replyRow).toHaveValue("");
  });

  test("⌥↑/⌥↓ jump between every widget, onto a proposal's reply row", async ({ page }) => {
    const { editor, proposal } = await placed(page, "jump");
    const focused = focusIn(proposal);
    const inDraft = () =>
      editor.evaluate((el: any) => {
        const { $from } = el.editor.state.selection;
        return document.activeElement === el && $from.parent.type.name === "promptDraft";
      });
    // From the text under it, up into its reply row.
    await editor.evaluate((el: any) => el.editor.commands.focus("end"));
    await page.keyboard.press("Alt+ArrowUp");
    await focused("[data-agent-widget-reply]").toBe(true);
    // From a field of it, on to the prompt widget above.
    await page.keyboard.press("Alt+ArrowUp");
    await expect.poll(inDraft).toBe(true);
    // And down again: into its reply row too, not its first field.
    await page.keyboard.press("Alt+ArrowDown");
    await focused("[data-agent-widget-reply]").toBe(true);
    // Not tinted as a selected block while the caret is in it.
    await expect(editor.locator(".node-agentWidgetProposal")).not.toHaveAttribute("data-widget-selected", "");
  });

  test("⌘/Ctrl+Enter in a field accepts", async ({ page }) => {
    const { proposal } = await placed(page, "chord");
    await field(proposal, "Title").locator("textarea").click();
    await page.keyboard.press("Control+Enter");
    expect(await sentReply(page)).toContain("Accepted, with these values:");
  });

  test("undo in the document never takes back an answer; typing on the selected widget goes into its reply row", async ({
    page,
  }) => {
    const { editor, proposal, file } = await placed(page, "undo");
    // Typing with it selected as a block: into the reply row, the widget kept.
    await field(proposal, "Title").locator("textarea").focus();
    await page.keyboard.press("Escape");
    await expect(editor.locator(".node-agentWidgetProposal")).toHaveAttribute("data-widget-selected", "");
    await page.keyboard.type("Soon");
    await expect(proposal.locator("[data-agent-widget-reply]")).toHaveValue("Soon");
    await expect(editor.locator("[data-agent-widget-kind]")).toHaveCount(1);

    await answer(proposal, "accept").click();
    await sentReply(page);
    await expect(proposal.locator('[data-proposal="accepted"]')).toBeVisible();
    // Back in the text, undo, again and again: still answered, in the file too.
    await editor.getByText("para two").click();
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(proposal.locator('[data-proposal="accepted"]')).toBeVisible();
    await expect(editor.locator("[data-agent-widget-kind]")).toHaveCount(1);
    await expect.poll(() => fileText(page, file)).toContain('"decision": "accepted"');
  });
});
