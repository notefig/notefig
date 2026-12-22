/**
 * A widget an agent places in the document (MET-322), end to end: the
 * recording's agent calls the real `place_widget` tool, the proposal shows
 * in the open document, the user edits it, and Accept or Decline goes to
 * the placing session as its next prompt, naming the widget. What the user
 * did is written into the widget's comment in the file. Its reply row is
 * an interaction widget's draft, the prompt widget's: document text.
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

/** The document's blocks, in order — without the pinned session's seat,
 *  a marker the editor draws before its card (MET-327). */
const blocks = (editor: Locator) => editor.locator("> :not([data-prompt-seat])");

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

/** The proposal's reply draft. */
const draftOf = (proposal: Locator) => proposal.locator("[data-prompt-draft]");

/** Types into the proposal's reply draft, the caret at its end. */
async function typeInDraft(page: Page, proposal: Locator, text: string) {
  await draftOf(proposal).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

/** Polls whether the document's caret is in the draft of the widget named
 *  `nodeName`. */
const caretInDraftOf = (editor: Locator, nodeName: string) =>
  expect.poll(() =>
    editor.evaluate((el: any, nodeName) => {
      const { $from } = el.editor.state.selection;
      return (
        document.activeElement === el &&
        $from.parent.type.name === "promptDraft" &&
        $from.node($from.depth - 1).type.name === nodeName
      );
    }, nodeName),
  );
const PROPOSAL_NODE = "agentWidgetProposal";
const PROMPT_NODE = "aiPrompt";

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
    await expect(blocks(editor).nth(2)).toHaveText("para one");
    await expect(blocks(editor).nth(3).locator("[data-agent-widget-kind]")).toHaveAttribute(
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
    // Then it is the prompt widget's round: what was sent, and the agent's
    // answer once done, as the prompt widget's done face shows it.
    const face = proposal.locator("[data-blob-phase]");
    await expect(face).toHaveAttribute("data-blob-phase", "done", { timeout: 15_000 });
    await expect(proposal.locator('[data-proposal="accepted"]')).toHaveText("New Linear ticket");
    await expect(proposal).toContainText("Created MET-341 with priority High.");
    await expect(proposal.locator("[data-proposal-field]")).toHaveCount(0);

    // Answered stays answered: the file says so. The agent's answer comes
    // back from the round's record, as a prompt widget's does.
    await page.reload();
    const reloaded = page.locator('[data-agent-widget-kind="proposal"]');
    await expect(reloaded.locator('[data-proposal="accepted"]')).toBeAttached({ timeout: 15_000 });
    await expect(reloaded.locator("[data-blob-phase]")).toHaveAttribute("data-blob-phase", "done", { timeout: 15_000 });
    await expect(reloaded).toContainText("Created MET-341 with priority High.");
  });

  test("Decline sends only that, with the reply row's note", async ({ page }) => {
    const { proposal } = await placed(page, "decline");
    await typeInDraft(page, proposal, "Not yet");
    await answer(proposal, "decline").click();
    const reply = await sentReply(page);
    expect(reply.endsWith("\n\nDeclined.\n\nNot yet")).toBe(true);
    await expect(proposal.locator('[data-proposal="declined"]')).toBeAttached();
    // Its title over the round; the draft is empty again.
    await expect(proposal.locator('[data-proposal="declined"]')).toHaveText("New Linear ticket");
    await expect(draftOf(proposal)).toHaveText("");
  });

  test("the mock agent's /propose places one with every field type, through the real tool", async ({ page }) => {
    await setupTestDatabase(page, "agent-widget-mock-propose");
    const editor = await openDocument(page, "/workspace/agent-widget-mock-propose", "notes.md", DOC);
    const prompt = await summonWidget(page, editor);
    await sendWidgetPrompt(page, prompt, "show me one /propose");
    const proposal = editor.locator('[data-agent-widget-kind="proposal"]');
    await expect(proposal).toBeVisible({ timeout: 30_000 });
    for (const type of ["text", "markdown", "tags", "scale", "number"]) {
      await expect(proposal.locator(`[data-proposal-type="${type}"]`).first()).toBeVisible();
    }
    await expect(proposal).toContainText("Team and project it belongs to");
  });

  test("the mock agent's /propose places one in an empty document too", async ({ page }) => {
    await setupTestDatabase(page, "agent-widget-mock-empty");
    const editor = await openDocument(page, "/workspace/agent-widget-mock-empty", "notes.md", "");
    const prompt = await summonWidget(page, editor);
    await sendWidgetPrompt(page, prompt, "show me one /propose-short");
    await expect(editor.locator('[data-agent-widget-kind="proposal"]')).toBeVisible({ timeout: 30_000 });
  });

  test("the mock agent's /propose-many N places N, the short one among them", async ({ page }) => {
    await setupTestDatabase(page, "agent-widget-mock-many");
    const editor = await openDocument(page, "/workspace/agent-widget-mock-many", "notes.md", DOC);
    const prompt = await summonWidget(page, editor);
    await sendWidgetPrompt(page, prompt, "a few /propose-many 3");
    const proposals = editor.locator('[data-agent-widget-kind="proposal"]');
    await expect(proposals).toHaveCount(3, { timeout: 30_000 });
    await expect(proposals.nth(1)).toContainText("Rename the session (2)");
    await expect(proposals.nth(1).locator("[data-proposal-field]")).toHaveCount(1);
  });

  test("its dot on the minimap asks for an answer until it has one (MET-323)", async ({ page }) => {
    const { proposal } = await placed(page, "minimap");
    const dot = page.locator('button[aria-label^="Jump to prompt: New Linear ticket"]');
    await expect(dot).toHaveAttribute("aria-label", /\(Needs your answer\)$/);
    await answer(proposal, "decline").click();
    await sentReply(page);
    await expect(dot).not.toHaveAttribute("aria-label", /Needs your answer/);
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
    // Then the reply draft, the last stop, as a prompt widget's draft is.
    await page.keyboard.press("ArrowDown");
    await caretInDraftOf(editor, PROPOSAL_NODE).toBe(true);
    // ArrowUp from the draft: back up into the answers.
    await page.keyboard.press("ArrowUp");
    await focused('[data-proposal-answer="accept"]').toBe(true);
    // Escape in a field: the widget selected as a block, the keys on it;
    // Enter goes into the draft, as on a prompt widget.
    await page.keyboard.press("Escape");
    await expect(editor.locator(".node-agentWidgetProposal")).toHaveAttribute("data-widget-selected", "");
    await page.keyboard.press("Enter");
    await caretInDraftOf(editor, PROPOSAL_NODE).toBe(true);
    // Escape in the draft: back to the document, under the widget, as from
    // a prompt widget's draft.
    await page.keyboard.press("Escape");
    await page.keyboard.type("?");
    await expect(editor.getByText("para two")).toHaveText("?para two");
    await page.keyboard.press("Backspace");
    // Up from the first field's start: back in the document.
    await field(proposal, "Title").locator("textarea").focus();
    await field(proposal, "Title").locator("textarea").evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains("ProseMirror"))).toBe(true);
    await page.keyboard.type("!");
    await expect(blocks(editor).nth(2)).toHaveText("para one!");
    // From the line below, ArrowUp goes in just as ArrowDown did from above:
    // into its last stop, the reply draft.
    await editor.getByText("para two").click();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowUp");
    await caretInDraftOf(editor, PROPOSAL_NODE).toBe(true);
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
    await expect(blocks(editor).nth(1)).toHaveClass(/node-aiPrompt/);
    await expect(blocks(editor).nth(2)).toHaveClass(/node-agentWidgetProposal/);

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
    const rowHeight = (row: Locator) => row.evaluate((el) => el.getBoundingClientRect().height);
    const promptDraft = editor.locator('[data-type="ai-prompt"] [data-prompt-draft]').first();
    expect(await rowHeight(draftOf(proposal))).toBe(await rowHeight(promptDraft));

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
    // Its controls are numbered in the order the page shows them, each family
    // on its own; one a style hides takes no number.
    const chordOf = (control: string, family: "" | "choice") =>
      proposal.evaluate(
        (scope, [control, family]) => {
          const controls = [...scope.querySelectorAll(`[data-block-control="${family}"]`)].filter((each) =>
            each.checkVisibility(),
          );
          return controls.findIndex((each) => each.matches(control)) + 1;
        },
        [control, family] as const,
      );
    // The keys are on it while the caret is in the reply draft: the
    // answer's chord sends it, with the note typed there.
    await typeInDraft(page, proposal, "Ship it");
    await expect(node).toHaveAttribute("data-control-keys", "");
    await page.keyboard.press(`Alt+Shift+${await chordOf('[data-proposal-answer="accept"]', "choice")}`);
    const reply = await sentReply(page);
    expect(reply).toContain("Accepted, with these values:");
    expect(reply.endsWith("\n\nShip it")).toBe(true);
    await expect(proposal.locator("[data-blob-phase]")).toHaveAttribute("data-blob-phase", "done", { timeout: 15_000 });

    // Selected as a block (Backspace from the line below, as a prompt
    // widget is), the chords still run: the prompt widget's ✕.
    await editor.getByText("para two").click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Backspace");
    await expect(node).toHaveAttribute("data-widget-selected", "");
    await expect(node).toHaveAttribute("data-control-keys", "");
    await page.keyboard.press(`Alt+${await chordOf('[aria-label="Dismiss"]', "")}`);
    await expect(editor.locator("[data-agent-widget-kind]")).toHaveCount(0);
  });

  test("Enter in the reply row, before answering, accepts: the values, then what was typed", async ({ page }) => {
    const { proposal, file } = await placed(page, "note");
    await typeInDraft(page, proposal, "Make it urgent first");
    await page.keyboard.press("Enter");
    const reply = await sentReply(page);
    expect(reply).toMatch(/^\[Widget proposal w_[a-z0-9]+ "New Linear ticket" in notes\.md\]\n\nAccepted, with these values:\n/);
    expect(reply).toMatch(/\n\nMake it urgent first$/);
    // Answered, as by Accept: the form gone, the decision in the file.
    await expect(proposal.locator('[data-proposal="accepted"]')).toBeVisible();
    await expect(answer(proposal, "accept")).toHaveCount(0);
    await expect.poll(() => fileText(page, file)).toContain('"decision": "accepted"');
    expect(await fileText(page, file)).toContain('"note": "Make it urgent first"');
    await expect(draftOf(proposal)).toHaveText("");
  });

  test("⌥↑/⌥↓ jump between every widget, onto a proposal's reply row", async ({ page }) => {
    const { editor } = await placed(page, "jump");
    // From the text under it, up into its reply draft.
    await editor.evaluate((el: any) => el.editor.commands.focus("end"));
    await page.keyboard.press("Alt+ArrowUp");
    await caretInDraftOf(editor, PROPOSAL_NODE).toBe(true);
    // On to the prompt widget above.
    await page.keyboard.press("Alt+ArrowUp");
    await caretInDraftOf(editor, PROMPT_NODE).toBe(true);
    // And down again: into its reply draft too, not its first field.
    await page.keyboard.press("Alt+ArrowDown");
    await caretInDraftOf(editor, PROPOSAL_NODE).toBe(true);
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
    // Typing with it selected as a block: into the reply draft, the widget
    // kept, as on a prompt widget.
    await field(proposal, "Title").locator("textarea").focus();
    await page.keyboard.press("Escape");
    await expect(editor.locator(".node-agentWidgetProposal")).toHaveAttribute("data-widget-selected", "");
    await page.keyboard.type("Soon");
    await expect(draftOf(proposal)).toHaveText("Soon");
    await expect(editor.locator("[data-agent-widget-kind]")).toHaveCount(1);

    await answer(proposal, "accept").click();
    await sentReply(page);
    await expect(proposal.locator('[data-proposal="accepted"]')).toBeAttached();
    // Back in the text, undo, again and again: still answered, in the file too.
    await editor.getByText("para two").click();
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(proposal.locator('[data-proposal="accepted"]')).toBeAttached();
    await expect(editor.locator("[data-agent-widget-kind]")).toHaveCount(1);
    await expect.poll(() => fileText(page, file)).toContain('"decision": "accepted"');
  });
});
