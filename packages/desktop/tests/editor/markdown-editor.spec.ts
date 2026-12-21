/**
 * Component-level tests for the markdown editing experience, run against
 * the dev-only /__harness/editor route (src/test-harness/editor-harness.tsx).
 *
 * Unlike tests/e2e/*, nothing here boots the workspace: each test loads
 * just the real TextEditor + SearchPanel against the real platform
 * adapter, configured through window.__EDITOR_HARNESS__ and observed
 * through window.__HARNESS__. Keep editor-behavior coverage here — it's
 * an order of magnitude cheaper than a full e2e test.
 */
import { test, expect, type Page } from "@playwright/test";
import { syntheticNativeDrag } from "../setup/drag-helpers";

const BASE = "/harness-ws";
const DOC = `${BASE}/doc.md`;

interface HarnessOptions {
  content?: string;
  files?: { path: string; content: string }[];
}

async function openHarness(page: Page, options: HarnessOptions = {}) {
  await page.addInitScript(
    ({ options, BASE, DOC }) => {
      (
        window as unknown as Record<string, unknown>
      ).__NOTEFIG_FORCE_INDEXEDDB__ = true;
      (window as unknown as Record<string, unknown>).__EDITOR_HARNESS__ = {
        basePath: BASE,
        filePath: DOC,
        ...options,
      };
    },
    { options, BASE, DOC },
  );
  await page.goto("/__harness/editor");
  await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 10_000 });
}

const getMarkdown = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        __HARNESS__: { getMarkdown: () => string | null };
      }
    ).__HARNESS__.getMarkdown(),
  );

const readFile = (page: Page, path: string) =>
  page.evaluate(
    (path) =>
      (
        window as unknown as {
          __HARNESS__: { readFile: (p: string) => Promise<string | null> };
        }
      ).__HARNESS__.readFile(path),
    path,
  );

test.describe("rendering & input rules", () => {
  test("renders the provided markdown", async ({ page }) => {
    await openHarness(page, {
      content: "# Hello Harness\n\nSome **bold** text.\n",
    });
    await expect(
      page.locator(".ProseMirror h1", { hasText: "Hello Harness" }),
    ).toBeVisible();
    await expect(page.locator(".ProseMirror strong")).toHaveText("bold");
  });

  test("markdown input rules: heading and list", async ({ page }) => {
    await openHarness(page, { content: "start\n" });
    const editor = page.locator(".ProseMirror");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End" as never).catch(() => {});
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("## Section");
    await page.keyboard.press("Enter");
    await page.keyboard.type("- item one");

    await expect(
      page.locator(".ProseMirror h2", { hasText: "Section" }),
    ).toBeVisible();
    await expect(
      page.locator(".ProseMirror li", { hasText: "item one" }),
    ).toBeVisible();
  });
});

test.describe("select all", () => {
  // A selection starting at a task list's first checkbox selected no text
  // while the global `[contenteditable="true"] *` rule made the checkbox's
  // label contents selectable (MET-294): ⌘A in a note opening with a task
  // list painted nothing, and elsewhere it took in the checkboxes' hidden
  // screen-reader names. The page is Win32, so Mod is Control.
  for (const [shape, content] of [
    ["opening with a task list", "- [ ] Hello\n- [ ] world\n- [ ] something else\n"],
    ["with a task list below a heading", "# Plan\n\n- [ ] Hello\n- [ ] world\n"],
  ] as const) {
    test(`selects the note's text and nothing else, ${shape}`, async ({ page }) => {
      await openHarness(page, { content });
      await page.locator(".ProseMirror p").last().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Control+a");
      const text = content.replace(/^# /, "").replace(/- \[ \] /g, "").replace(/\n+/g, "");
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().replace(/\s+/g, ""))).toBe(text.replace(/\s+/g, ""));
    });
  }
});

test.describe("persistence", () => {
  test("autosave writes the edited markdown through the adapter", async ({
    page,
  }) => {
    await openHarness(page, { content: "# Doc\n" });
    const editor = page.locator(".ProseMirror");
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("freshly typed line");

    await expect
      .poll(() => readFile(page, DOC), { timeout: 5_000 })
      .toContain("freshly typed line");
    // serialization round-trip stays markdown
    expect(await getMarkdown(page)).toContain("# Doc");
  });
});

test.describe("frontmatter properties", () => {
  test("editing through the popover saves frontmatter without touching the body", async ({
    page,
  }) => {
    await openHarness(page, {
      content: "---\ntitle: Draft\n---\n\n# Doc\n\nBody text.\n",
    });
    // The yaml never renders in the document itself.
    await expect(page.locator(".ProseMirror")).not.toContainText("Draft");

    await page.getByRole("radio", { name: "Properties" }).click();
    const popover = page.getByRole("dialog");
    await expect(
      popover.getByRole("textbox", { name: "Property name title" }),
    ).toBeVisible();

    // Edit the existing value.
    const valueInput = popover.getByRole("textbox", { name: "Value of title" });
    await valueInput.fill("Final");
    await valueInput.press("Enter");

    // Add a new property.
    await popover.getByRole("textbox", { name: "New property name" }).fill("status");
    await popover.getByRole("textbox", { name: "New property value" }).fill("done");
    await popover.getByRole("textbox", { name: "New property value" }).press("Enter");

    await expect
      .poll(() => readFile(page, DOC), { timeout: 5_000 })
      .toBe("---\ntitle: Final\nstatus: done\n---\n\n# Doc\n\nBody text.");

    // Delete both properties: the fences must leave the file entirely.
    await popover.getByRole("button", { name: "Delete title" }).click();
    await popover.getByRole("button", { name: "Delete status" }).click();
    await expect
      .poll(() => readFile(page, DOC), { timeout: 5_000 })
      .toBe("# Doc\n\nBody text.");
  });

  test("toolbar button toggles the popover closed instead of reopening", async ({
    page,
  }) => {
    await openHarness(page, { content: "---\ntitle: Draft\n---\n\n# Doc\n" });
    const button = page.getByRole("radio", { name: "Properties" });

    await button.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await button.click();
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await button.click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("undoing a hidden frontmatter change opens the popover", async ({
    page,
  }) => {
    await openHarness(page, { content: "---\ntitle: Draft\n---\n\n# Doc\n" });
    const button = page.getByRole("radio", { name: "Properties" });

    await button.click();
    const valueInput = page
      .getByRole("dialog")
      .getByRole("textbox", { name: "Value of title" });
    await valueInput.fill("Final");
    await valueInput.press("Enter");
    await button.click();
    await expect(page.getByRole("dialog")).not.toBeVisible();

    // Let the autosave land, then undo through the editor command (the
    // ⌘Z→undo binding is stock tiptap; synthetic modifier keystrokes are
    // unreliable in the harness right after popover focus juggling).
    await expect
      .poll(() => readFile(page, DOC), { timeout: 5_000 })
      .toContain("title: Final");
    await page.locator(".ProseMirror").click();
    await page.evaluate(() => {
      const dom = document.querySelector(".ProseMirror") as unknown as {
        editor: { commands: { undo: () => boolean } };
      };
      dom.editor.commands.undo();
    });

    // The change is invisible in the page, so the popover opens to show it.
    await expect(
      page.getByRole("dialog").getByRole("textbox", { name: "Value of title" }),
    ).toHaveValue("Draft");
    expect(await getMarkdown(page)).toContain("title: Draft");
  });
});

test.describe("images", () => {
  const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  test("pasting an image writes an asset and inserts the node", async ({
    page,
  }) => {
    await openHarness(page);
    await page.locator(".ProseMirror").click();

    await page.evaluate((bytes) => {
      const file = new File([new Uint8Array(bytes)], "shot.png", {
        type: "image/png",
      });
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      document.querySelector(".ProseMirror")!.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dataTransfer,
        }),
      );
    }, PNG_BYTES);

    // node appears (broken-image fallback is fine — bytes aren't a real png)
    await expect(
      page.locator(".ProseMirror [data-drag-handle]"),
    ).toBeVisible();
    // and the asset was written under <basePath>/assets/
    await expect
      .poll(() => getMarkdown(page), { timeout: 5_000 })
      .toMatch(/assets\/pasted-\d+\.png/);
  });

  test("dropping an image file inserts a node with a deduped asset name", async ({
    page,
  }) => {
    await openHarness(page);

    await page.evaluate((bytes) => {
      const file = new File([new Uint8Array(bytes)], "photo.png", {
        type: "image/png",
      });
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      const target = document.querySelector(".ProseMirror p")!;
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer,
          clientX: rect.left + 5,
          clientY: rect.top + 5,
        }),
      );
    }, PNG_BYTES);

    await expect
      .poll(() => getMarkdown(page), { timeout: 5_000 })
      .toContain("assets/photo.png");
    expect(await readFile(page, `${BASE}/assets/photo.png`)).not.toBeNull();
  });

  test("block drag handle reorders content", async ({ page }) => {
    await openHarness(page, {
      content: "First paragraph.\n\nSecond paragraph.\n",
    });
    await page
      .locator(".ProseMirror p", { hasText: "First paragraph" })
      .hover();
    await expect(page.locator(".drag-handle")).toBeVisible();

    await syntheticNativeDrag(
      page,
      ".drag-handle",
      ".ProseMirror > p:nth-of-type(2)",
    );

    const paragraphs = page.locator(".ProseMirror > p");
    await expect(paragraphs.nth(0)).toContainText("Second paragraph");
    await expect(paragraphs.nth(1)).toContainText("First paragraph");
  });

  // MET-306: a task item's first text is its checkbox's screen-reader name,
  // a clipped box off the row; an image has no text at all. The grip sits
  // level with the task's text and the image's top, not their middles.
  test("drag handle is level with a task's text and an image's top", async ({
    page,
  }) => {
    // A 1px PNG, drawn tall: the image's box is what places the grip.
    const image =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    await openHarness(page, {
      content: `- [ ] first task\n- [x] second task\n\n![](data:image/png;base64,${image})\n\nafter\n`,
    });

    await page.addStyleTag({
      content: ".ProseMirror img { width: 300px; height: 200px; }",
    });

    const handleCentre = async () => {
      const box = (await page.locator(".drag-handle").boundingBox())!;
      return box.y + box.height / 2;
    };
    const hoverAt = async (x: number, y: number) => {
      await page.mouse.move(x + 20, y + 2);
      await page.mouse.move(x, y + 6, { steps: 4 });
      await expect(page.locator(".drag-handle")).toBeVisible();
    };

    const text = (await page
      .locator('ul[data-type="taskList"] > li p', { hasText: "first task" })
      .boundingBox())!;
    await hoverAt(text.x + 10, text.y);
    // Off by the checkbox name's row before the fix: ~17px.
    await expect
      .poll(async () =>
        Math.abs((await handleCentre()) - (text.y + text.height / 2)),
      )
      .toBeLessThan(4);

    const img = (await page.locator(".ProseMirror img").boundingBox())!;
    await hoverAt(img.x + 10, img.y);
    // Within the image's first line: below its top, so not still beside
    // the task above, and well above its middle (100px down).
    await expect
      .poll(async () => {
        const centre = await handleCentre();
        return centre > img.y && centre < img.y + 40;
      })
      .toBe(true);
  });
});

test.describe("native format events", () => {
  const dispatchFormat = (page: Page, inputType: string) =>
    page.evaluate((inputType) => {
      const event = new InputEvent("beforeinput", {
        inputType,
        bubbles: true,
        cancelable: true,
      });
      document.querySelector(".ProseMirror")!.dispatchEvent(event);
      return event.defaultPrevented;
    }, inputType);

  // Selecting via the harness (through the editor) rather than keyboard or
  // mouse: browser-driven selection reaches ProseMirror asynchronously via
  // selectionchange, which races with the synchronous dispatch below.
  const selectAll = (page: Page) =>
    page.evaluate(() =>
      (
        window as unknown as { __HARNESS__: { selectAll: () => void } }
      ).__HARNESS__.selectAll(),
    );

  test("OS Font menu inputTypes apply the matching marks", async ({
    page,
  }) => {
    await openHarness(page, { content: "styled\n" });
    await selectAll(page);

    expect(await dispatchFormat(page, "formatBold")).toBe(true);
    await expect(page.locator(".ProseMirror strong")).toHaveText("styled");

    await dispatchFormat(page, "formatUnderline");
    await dispatchFormat(page, "formatStrikeThrough");

    const markdown = await getMarkdown(page);
    expect(markdown).toContain("**");
    expect(markdown).toContain("<u>");
    expect(markdown).toContain("~~");
  });

  test("unmapped format inputTypes are swallowed without changes", async ({
    page,
  }) => {
    await openHarness(page, { content: "plain\n" });
    await selectAll(page);

    const before = await getMarkdown(page);
    expect(await dispatchFormat(page, "formatJustifyCenter")).toBe(true);
    expect(await getMarkdown(page)).toBe(before);
  });
});

test.describe("search", () => {
  test("finds matches across workspace files and opens them", async ({
    page,
  }) => {
    await openHarness(page, {
      content: "# Doc\n\nneedle in the open doc\n",
      files: [
        { path: `${BASE}/notes/a.md`, content: "# A\n\na needle here\n" },
        { path: `${BASE}/notes/b.md`, content: "# B\n\nnothing to see\n" },
      ],
    });

    const input = page.getByPlaceholder(/search/i).first();
    await input.fill("needle");

    // matches from both the open doc and the seeded file, not from b.md
    await expect(page.getByText("a.md")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("doc.md")).toBeVisible();
    await expect(page.getByText("b.md")).not.toBeVisible();

    // clicking a match in another file routes through openFile
    await page.getByText("a needle here").click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __HARNESS__: { opened: { tabId: string }[] };
              }
            ).__HARNESS__.opened.map((o) => o.tabId),
        ),
      )
      .toContain(`${BASE}/notes/a.md`);
  });

  test("clicking a match places the cursor on that occurrence", async ({
    page,
  }) => {
    // Markdown-rich doc where the raw file has many lines (fences, table
    // delimiter rows, blank lines) that don't exist in the rendered text —
    // the clicked occurrence must still be the one selected.
    await openHarness(page, {
      content: [
        "# Notes",
        "",
        "The first needle sits here.",
        "",
        "```js",
        "const app = start();",
        "```",
        "",
        "| Key | Value |",
        "| --- | ----- |",
        "| a   | 1     |",
        "",
        "The second needle sits here.",
        "",
        "The third needle sits here.",
        "",
      ].join("\n"),
    });

    const input = page.getByPlaceholder(/search/i).first();
    await input.fill("needle");

    // The search rows render the raw line content; scope to buttons so we
    // don't click the editor's copy of the same text.
    await page
      .locator("button", { hasText: "The first needle sits here." })
      .click();

    await expect
      .poll(() =>
        page.evaluate(() => {
          const sel = window.getSelection();
          return {
            text: sel?.toString() ?? "",
            block:
              sel?.anchorNode?.parentElement?.closest("p")?.textContent ?? "",
          };
        }),
      )
      .toEqual({
        text: "needle",
        block: "The first needle sits here.",
      });
  });
});

test.describe("prompt widget navigation", () => {
  test("hotkeys jump between prompt widgets in document order", async ({
    page,
  }) => {
    await openHarness(page, {
      content: [
        "para one",
        "",
        '<!-- notefig:prompt id="blob_a" task="task_a" -->',
        "",
        "para two",
        "",
        '<!-- notefig:prompt id="blob_b" task="task_b" -->',
        "",
        "para three",
        "",
        '<!-- notefig:prompt id="blob_c" task="task_c" -->',
        "",
      ].join("\n"),
    });

    await expect(page.locator('[data-type="ai-prompt"]')).toHaveCount(3);
    // The page's own Mod: the device profile says Windows, whatever the host.
    const mod = await page.evaluate(() =>
      navigator.platform.includes("Mac") ? "Meta" : "Control",
    );

    const activeBlob = () =>
      page.evaluate(() => {
        const widget = document
          .getSelection()
          ?.anchorNode?.parentElement?.closest('[data-type="ai-prompt"]');
        return widget?.getAttribute("data-blob-id") ?? null;
      });

    // Focus the editor in the prose before the first widget.
    await page
      .locator(".ProseMirror p", { hasText: "para one" })
      .first()
      .click();
    await expect.poll(activeBlob).toBeNull();

    // ⌘↓ is the document's end, not a widget.
    await page.keyboard.press(`${mod}+ArrowDown`);
    await expect.poll(activeBlob).toBeNull();
    await page
      .locator(".ProseMirror p", { hasText: "para one" })
      .first()
      .click();

    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(activeBlob).toBe("blob_a");

    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(activeBlob).toBe("blob_b");

    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(activeBlob).toBe("blob_c");

    // Wraps to the first widget.
    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(activeBlob).toBe("blob_a");

    await page.keyboard.press("Alt+ArrowUp");
    await expect.poll(activeBlob).toBe("blob_c");

    await page.keyboard.press(`${mod}+Shift+ArrowUp`);
    await expect.poll(activeBlob).toBe("blob_a");

    await page.keyboard.press(`${mod}+Shift+ArrowDown`);
    await expect.poll(activeBlob).toBe("blob_c");
  });

  test("a jump to a far widget centers it in the viewport, not on an edge (MET-286)", async ({
    page,
  }) => {
    // Widgets well over a viewport apart, with enough content after the last
    // one that centering is reachable (the scroll can't go past the end).
    const filler = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => [`filler paragraph ${i}`, ""]).flat();
    await openHarness(page, {
      content: [
        "para one",
        "",
        '<!-- notefig:prompt id="blob_a" task="task_a" -->',
        "",
        ...filler(0, 120),
        "",
        '<!-- notefig:prompt id="blob_b" task="task_b" -->',
        "",
        ...filler(120, 240),
        "",
        '<!-- notefig:prompt id="blob_c" task="task_c" -->',
        "",
        ...filler(240, 300),
        "",
      ].join("\n"),
    });

    // The widget's rect relative to the document's scroller, where a
    // minimal scroll would leave it within a line of the viewport edge.
    const widgetRect = (id: string) =>
      page.evaluate((id) => {
        const widget = document.querySelector(
          `[data-type="ai-prompt"][data-blob-id="${id}"]`,
        );
        const scroller = document.querySelector(".tiptap-editor-wrapper");
        if (
          !(widget instanceof HTMLElement) ||
          !(scroller instanceof HTMLElement)
        )
          return null;
        const w = widget.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        return {
          center: (w.top + w.bottom) / 2 - s.top,
          scrollerHeight: s.height,
          scrollTop: scroller.scrollTop,
        };
      }, id);
    const isCentered = (id: string) =>
      page.evaluate((id) => {
        const widget = document.querySelector(
          `[data-type="ai-prompt"][data-blob-id="${id}"]`,
        );
        const scroller = document.querySelector(".tiptap-editor-wrapper");
        if (
          !(widget instanceof HTMLElement) ||
          !(scroller instanceof HTMLElement)
        )
          return false;
        const w = widget.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        return (
          Math.abs((w.top + w.bottom) / 2 - s.top - s.height / 2) <
          s.height * 0.1
        );
      }, id);

    await page
      .locator(".ProseMirror p", { hasText: "para one" })
      .first()
      .click();

    // Forward, into the middle of the document: scrolled there AND centered.
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("Alt+ArrowDown");
    await expect
      .poll(async () => (await widgetRect("blob_b"))?.scrollTop)
      .toBeGreaterThan(0);
    await expect.poll(async () => isCentered("blob_b")).toBe(true);

    // Backward from below: the previous widget centers rather than
    // hugging the top edge.
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("Alt+ArrowUp");
    await expect.poll(async () => isCentered("blob_b")).toBe(true);
  });

  test("a jump into a draft taller than the viewport keeps the caret in view (MET-286)", async ({
    page,
  }) => {
    // Widgets a viewport or more apart, with enough content after each that
    // centering is reachable (the scroll can't go past the end).
    const filler = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => `filler line ${i}`);
    await openHarness(page, {
      content: [
        "para one",
        "",
        '<!-- notefig:prompt id="blob_a" task="task_a" -->',
        "",
        ...filler(0, 100),
        "",
        '<!-- notefig:prompt id="blob_b" task="task_b" -->',
        "",
        ...filler(100, 140),
        "",
      ].join("\n"),
    });

    // Where the DOM caret sits, relative to the document's scroller, plus
    // which widget it is in.
    const caretLanding = () =>
      page.evaluate(() => {
        const selection = document.getSelection();
        const widget = selection?.anchorNode?.parentElement?.closest(
          '[data-type="ai-prompt"]',
        );
        const scroller = document.querySelector(".tiptap-editor-wrapper");
        if (
          !(widget instanceof HTMLElement) ||
          !selection?.rangeCount ||
          !(scroller instanceof HTMLElement)
        )
          return null;
        const caret = selection.getRangeAt(0).getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        return {
          blob: widget.getAttribute("data-blob-id"),
          caretMid: (caret.top + caret.bottom) / 2 - s.top,
          scrollerHeight: s.height,
        };
      });
    const draftBox = (id: string) =>
      page.evaluate((id) => {
        const draft = document.querySelector(
          `[data-type="ai-prompt"][data-blob-id="${id}"] [data-prompt-draft]`,
        );
        const scroller = document.querySelector(".tiptap-editor-wrapper");
        if (!(draft instanceof HTMLElement) || !(scroller instanceof HTMLElement))
          return null;
        const s = scroller.getBoundingClientRect();
        const d = draft.getBoundingClientRect();
        return { height: d.height, top: d.top - s.top };
      }, id);

    await page
      .locator(".ProseMirror p", { hasText: "para one" })
      .first()
      .click();

    // Jump into the first widget and fill its draft past the viewport: the
    // caret ends up on the draft's last line.
    await page.keyboard.press("Alt+ArrowDown");
    await expect
      .poll(async () => (await caretLanding())?.blob)
      .toBe("blob_a");
    await page.keyboard.insertText("lorem ipsum dolor sit ".repeat(300));
    const frame = (await caretLanding())!.scrollerHeight;
    const draft = await draftBox("blob_a");
    expect(draft!.height).toBeGreaterThan(frame);

    // Jump away and back: the end of the draft is what shows, its caret
    // clear of the edges — the draft as a whole would center past its own
    // caret, leaving it below the fold.
    // The card's height is still settling after the big insert, so the
    // landing is polled rather than read once.
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("Alt+ArrowUp");
    const caretLandedInView = () =>
      page.evaluate(() => {
        const selection = document.getSelection();
        const widget = selection?.anchorNode?.parentElement?.closest(
          '[data-type="ai-prompt"]',
        );
        const scroller = document.querySelector(".tiptap-editor-wrapper");
        if (
          !(widget instanceof HTMLElement) ||
          !selection?.rangeCount ||
          !(scroller instanceof HTMLElement)
        )
          return false;
        const caret = selection.getRangeAt(0).getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        return (
          widget.getAttribute("data-blob-id") === "blob_a" &&
          caret.top > s.top + 10 &&
          caret.bottom < s.bottom - 10
        );
      });
    await expect.poll(caretLandedInView).toBe(true);
    // And the draft's start really is scrolled past — it was not centered
    // as a whole.
    expect((await draftBox("blob_a"))!.top).toBeLessThan(0);
  });

  test("deleting the widget just after a jump leaves the scroll alone (MET-286)", async ({
    page,
  }) => {
    // Real paragraphs, not soft-wrapped lines: the widget must sit deep
    // enough that centering it takes a scroll (with room below to do it).
    const filler = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => [`filler paragraph ${i}`, ""]).flat();
    await openHarness(page, {
      content: [
        "para one",
        "",
        '<!-- notefig:prompt id="blob_a" task="task_a" -->',
        "",
        ...filler(0, 200),
        '<!-- notefig:prompt id="blob_b" task="task_b" -->',
        "",
        ...filler(200, 400),
        "",
      ].join("\n"),
    });

    const scrollTop = () =>
      page.evaluate(() => {
        const scroller = document.querySelector(".tiptap-editor-wrapper");
        return scroller instanceof HTMLElement ? scroller.scrollTop : null;
      });

    await page
      .locator(".ProseMirror p", { hasText: "para one" })
      .first()
      .click();
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("Alt+ArrowDown");
    await expect
      .poll(async () => (await scrollTop()) ?? 0)
      .toBeGreaterThan(1000);
    const landed = (await scrollTop())!;

    // Backspace on the empty composer the jump just landed in removes the
    // widget while the jump's settle watch is still running.
    await page.keyboard.press("Backspace");
    await expect
      .poll(() => page.locator('[data-blob-id="blob_b"]').count())
      .toBe(0);

    // The watch stops instead of walking the scroll toward the document
    // top: the viewport stays around the removal.
    await page.waitForTimeout(600);
    expect((await scrollTop())!).toBeGreaterThanOrEqual(landed - 700);
  });

  /** Widget `id` against the document's scroller, and its scroll. */
  const placeOf = (page: Page, id: string) =>
    page.evaluate((id) => {
      const widget = document.querySelector(`[data-type="ai-prompt"][data-blob-id="${id}"]`)!;
      const draft = widget.querySelector("[data-prompt-draft]")!.getBoundingClientRect();
      const scroller = document.querySelector(".tiptap-editor-wrapper")!;
      const s = scroller.getBoundingClientRect();
      const w = widget.getBoundingClientRect();
      return {
        top: w.top - s.top,
        bottom: w.bottom - s.top,
        draftTop: draft.top - s.top,
        draftBottom: draft.bottom - s.top,
        height: scroller.clientHeight,
        scrollTop: scroller.scrollTop,
      };
    }, id);
  const scrollTo = (page: Page, top: number) =>
    page.evaluate((top) => {
      document.querySelector(".tiptap-editor-wrapper")!.scrollTop = top;
    }, top);
  /** Records where the page is on each frame from now on. */
  const recordScroll = async (page: Page) => {
    await page.evaluate(() => {
      const scroller = document.querySelector(".tiptap-editor-wrapper")!;
      const tops: number[] = ((window as unknown as Record<string, number[]>).__tops = []);
      const record = () => {
        tops.push(scroller.scrollTop);
        requestAnimationFrame(record);
      };
      record();
    });
    return () => page.evaluate(() => (window as unknown as Record<string, number[]>).__tops);
  };
  const paragraphs = (count: number) =>
    Array.from({ length: count }, (_, i) => [`filler paragraph ${i}`, ""]).flat();
  const prompt = (name: string) => [`<!-- notefig:prompt id="blob_${name}" task="task_${name}" -->`, ""];
  const caretIn = (page: Page, id: string) =>
    expect.poll(() =>
      page.evaluate(
        () =>
          document
            .getSelection()
            ?.anchorNode?.parentElement?.closest('[data-type="ai-prompt"]')
            ?.getAttribute("data-blob-id") ?? null,
      ),
    ).toBe(id);

  test("a jump to a widget in view leaves the page where it is (MET-325)", async ({ page }) => {
    await openHarness(page, {
      content: ["para one", "", ...paragraphs(20), ...prompt("a"), "between", "", ...prompt("b"), ...paragraphs(60)].join("\n"),
    });
    await expect(page.locator('[data-type="ai-prompt"]')).toHaveCount(2);
    await page.locator(".ProseMirror p", { hasText: "para one" }).first().click();
    const first = await placeOf(page, "blob_a");
    // Both in view, the first right at the top edge: centering would move.
    await scrollTo(page, first.scrollTop + first.top - 4);
    const before = (await placeOf(page, "blob_a")).scrollTop;
    const tops = await recordScroll(page);
    await page.keyboard.press("Alt+ArrowDown");
    await caretIn(page, "blob_a");
    await page.keyboard.press("Alt+ArrowDown");
    await caretIn(page, "blob_b");
    await page.waitForTimeout(500);
    for (const top of await tops()) expect(Math.abs(top - before)).toBeLessThanOrEqual(1);
  });

  test("a jump to a widget near by glides only as far as shows it whole (MET-325)", async ({ page }) => {
    await openHarness(page, {
      content: ["para one", "", ...paragraphs(60), ...prompt("a"), ...paragraphs(60)].join("\n"),
    });
    await expect(page.locator('[data-type="ai-prompt"]')).toHaveCount(1);
    await page.locator(".ProseMirror p", { hasText: "para one" }).first().click();
    const start = await placeOf(page, "blob_a");
    // Just under the fold.
    const from = Math.round(start.scrollTop + start.top - start.height - 40);
    expect(from).toBeGreaterThan(0);
    await scrollTo(page, from);
    const tops = await recordScroll(page);
    await page.keyboard.press("Alt+ArrowDown");
    await caretIn(page, "blob_a");
    await page.waitForTimeout(700);
    const landed = await placeOf(page, "blob_a");
    // Whole, a tenth of the viewport clear of the bottom edge.
    expect(Math.abs(landed.height - landed.bottom - landed.height * 0.1)).toBeLessThanOrEqual(2);
    // On the way: forward only, through places between.
    const path = await tops();
    expect(path.every((top, i) => i === 0 || top >= path[i - 1] - 1)).toBe(true);
    expect(path.some((top) => top > from + 5 && top < landed.scrollTop - 5)).toBe(true);
  });

  test("a widget taller than the viewport lands with its input in view, from above and below (MET-325)", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 420 });
    await openHarness(page, {
      content: ["para one", "", ...paragraphs(40), ...prompt("a"), ...paragraphs(40), "para last", ""].join("\n"),
    });
    await expect(page.locator('[data-type="ai-prompt"]')).toHaveCount(1);
    // A tall answer above the input, as a card shows one.
    await page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent = '[data-type="ai-prompt"] { display: block; padding-top: 900px; }';
      document.head.append(style);
    });
    const inputShows = async () => {
      await caretIn(page, "blob_a");
      await page.waitForTimeout(700);
      const at = await placeOf(page, "blob_a");
      expect(at.bottom - at.top).toBeGreaterThan(at.height);
      expect(at.draftTop).toBeGreaterThanOrEqual(-1);
      expect(at.draftBottom).toBeLessThanOrEqual(at.height + 1);
      // The rest of the viewport is the widget's.
      expect(at.top).toBeLessThanOrEqual(1);
      expect(at.bottom).toBeGreaterThanOrEqual(at.height - 1);
    };
    await page.locator(".ProseMirror p", { hasText: "para one" }).first().click();
    await page.keyboard.press("Alt+ArrowDown");
    await inputShows();
    await page.locator(".ProseMirror p", { hasText: "para last" }).click();
    await page.keyboard.press("Alt+ArrowUp");
    await inputShows();
  });

  /** A document with its one widget far down, the caret at the top. */
  const openFarWidget = async (page: Page) => {
    await openHarness(page, {
      content: ["para one", "", ...paragraphs(200), ...prompt("a"), ...paragraphs(40), "para last", ""].join("\n"),
    });
    await expect(page.locator('[data-type="ai-prompt"]')).toHaveCount(1);
    await page.locator(".ProseMirror p", { hasText: "para one" }).first().click();
  };
  const inView = async (page: Page) => {
    const at = await placeOf(page, "blob_a");
    return at.top >= 0 && at.bottom <= at.height;
  };

  test("the wheel, a flick's tail say, doesn't strand a jump, and is free after it (MET-325)", async ({ page }) => {
    await openFarWidget(page);
    await page.locator(".tiptap-editor-wrapper").hover();
    await page.keyboard.press("Alt+ArrowDown");
    await page.mouse.wheel(0, 3);
    await page.waitForTimeout(400);
    expect(await inView(page)).toBe(true);
    // Landed, with the card still followed: the page is the wheel's.
    await page.mouse.wheel(0, -900);
    await expect.poll(() => inView(page)).toBe(false);
    await page.waitForTimeout(700);
    expect(await inView(page)).toBe(false);
  });

  test("leaving a widget selected as a block isn't pulled back as its card grows (MET-325)", async ({ page }) => {
    await openFarWidget(page);
    // Its round running: no draft to take the caret.
    await page.addStyleTag({ content: "[data-prompt-draft] { display: none !important; }" });
    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(() => inView(page)).toBe(true);
    // The page has landed once it has held still a moment.
    await page.waitForTimeout(150);
    const atEnd = await page.evaluate(async () => {
      const scroller = document.querySelector(".tiptap-editor-wrapper")!;
      const { editor } = document.querySelector(".ProseMirror") as unknown as {
        editor: { commands: { setTextSelection(pos: number): void }; state: { doc: { content: { size: number } } } };
      };
      document.querySelector(".ProseMirror")!.dispatchEvent(new KeyboardEvent("keydown", { key: "F9", bubbles: true }));
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      scroller.scrollTop = scroller.scrollHeight;
      document.querySelector<HTMLElement>('[data-type="ai-prompt"]')!.style.paddingBottom = "30px";
      await new Promise((resolve) => setTimeout(resolve, 300));
      return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    });
    expect(atEnd).toBeLessThanOrEqual(60);
  });

  test("a key that goes elsewhere during a jump wins (MET-325)", async ({ page }) => {
    await openFarWidget(page);
    // ⌘/Ctrl+End, as an app key would do it, once the page is moving.
    await page.evaluate(() => {
      const scroller = document.querySelector(".tiptap-editor-wrapper")!;
      const { editor } = document.querySelector(".ProseMirror") as unknown as {
        editor: { commands: { setTextSelection(pos: number): void }; state: { doc: { content: { size: number } } } };
      };
      document.addEventListener("keydown", (event) => {
        if (event.key !== "F9") return;
        editor.commands.setTextSelection(editor.state.doc.content.size - 1);
        scroller.scrollTop = scroller.scrollHeight;
      });
      const start = () => {
        if (scroller.scrollTop < 5) return void requestAnimationFrame(start);
        document.querySelector(".ProseMirror")!.dispatchEvent(new KeyboardEvent("keydown", { key: "F9", bubbles: true }));
      };
      start();
    });
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForTimeout(700);
    const atEnd = await page.evaluate(() => {
      const scroller = document.querySelector(".tiptap-editor-wrapper")!;
      return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    });
    expect(atEnd).toBeLessThanOrEqual(1);
  });

  test("a tall widget asking for permission lands with the ask in view (MET-325)", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 420 });
    await openFarWidget(page);
    // A running round, faked on the card: its draft row hidden, the ask
    // under a long answer.
    await page.evaluate(() => {
      const widget = document.querySelector('[data-type="ai-prompt"]')!;
      const style = document.createElement("style");
      style.textContent = "[data-prompt-draft] { display: none !important; } #ask { height: 60px; margin-top: 900px; }";
      document.head.append(style);
      const ask = document.createElement("div");
      ask.id = "ask";
      ask.setAttribute("data-permission-card", "");
      widget.append(ask);
    });
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForTimeout(700);
    await expect(page.locator("#ask")).toBeInViewport({ ratio: 1 });
  });

  test("with reduced motion a jump moves at once (MET-325)", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openHarness(page, {
      content: ["para one", "", ...paragraphs(200), ...prompt("a"), ...paragraphs(40)].join("\n"),
    });
    await expect(page.locator('[data-type="ai-prompt"]')).toHaveCount(1);
    await page.locator(".ProseMirror p", { hasText: "para one" }).first().click();
    const tops = await recordScroll(page);
    await page.keyboard.press("Alt+ArrowDown");
    await caretIn(page, "blob_a");
    await page.waitForTimeout(500);
    const landed = (await placeOf(page, "blob_a")).scrollTop;
    expect(landed).toBeGreaterThan(1000);
    expect((await tops()).filter((top) => top > 5 && top < landed - 5)).toEqual([]);
  });
});
