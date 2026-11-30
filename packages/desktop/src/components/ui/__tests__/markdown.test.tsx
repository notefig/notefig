import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createElement } from "react";
import { CoreProvider } from "@notefig/core/react";
import { Markdown } from "@/components/ui/markdown";
import type { IPlatformAdapter } from "@/adapters/platform-adapter.interface";
import { createTestCore } from "@/testing/test-core";
import "@/utils/intl";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

// Links open through the platform's ui surface.
const ui = { openExternal: vi.fn() } as unknown as IPlatformAdapter["ui"];
const core = createTestCore({ platform: { ui } });

function render(text: string) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(CoreProvider, {
        core,
        children: createElement(Markdown, { text }),
      }),
    ),
  );
}

/** Rendering goes through the conversion worker (inline fallback in jsdom,
 *  which has no Worker) — poll until the HTML lands. */
async function renderResolved(text: string) {
  render(text);
  for (let i = 0; i < 200; i++) {
    const prose = container!.querySelector(".rendered");
    if (prose && prose.innerHTML !== "") return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error("Markdown never rendered");
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

describe("Markdown", () => {
  it("renders markdown structure (bold, inline code, lists)", async () => {
    await renderResolved("**bold** and `code`\n\n- one\n- two");
    expect(container!.querySelector("strong")?.textContent).toBe("bold");
    expect(container!.querySelector("code")?.textContent).toBe("code");
    expect(container!.querySelectorAll("li")).toHaveLength(2);
  });

  it("escapes raw HTML in model output instead of rendering it", async () => {
    await renderResolved('<img src=x onerror="boom()"> hi');
    expect(container!.querySelector("img")).toBeNull();
    expect(container!.textContent).toContain("<img");
  });

  it("gives each plain code block a copy button that copies its code", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await renderResolved(
      "Run:\n\n```sh\nnpm ci\nnpm test\n```\n\nthen\n\n    indented one\n\nand `inline` code.",
    );
    const buttons = container!.querySelectorAll<HTMLButtonElement>('button[aria-label="Copy code"]');
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[0].click());
    expect(writeText).toHaveBeenCalledWith("npm ci\nnpm test");
    // The check shows for a beat.
    expect(buttons[0].hasAttribute("data-copied")).toBe(true);
    await act(async () => buttons[1].click());
    expect(writeText).toHaveBeenLastCalledWith("indented one");
  });

  it("keeps a copied check through later renders, and a button per block as the reply grows", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    const text = "```sh\nnpm ci\n```";
    await renderResolved(text);
    const buttons = () => container!.querySelectorAll<HTMLButtonElement>('button[aria-label="Copy code"]');
    const copied = buttons()[0];
    await act(async () => copied.click());
    // A re-render with the same text (a parent's state changed): the HTML
    // stays as it is, the check showing on the same button.
    act(() =>
      root!.render(createElement(CoreProvider, { core, children: createElement(Markdown, { text }) })),
    );
    expect(buttons()[0]).toBe(copied);
    expect(copied.hasAttribute("data-copied")).toBe(true);
    // A streamed reply grows: new HTML, and a button in each block of it.
    const grown = `${text}\n\nthen\n\n\`\`\`sh\nnpm test\n\`\`\``;
    act(() =>
      root!.render(createElement(CoreProvider, { core, children: createElement(Markdown, { text: grown }) })),
    );
    await expect.poll(() => buttons().length).toBe(2);
  });

  it("leaves a drawn fence, a diagram, without a copy button", async () => {
    await renderResolved("```mermaid\ngraph TD; A-->B\n```");
    expect(container!.querySelector('button[aria-label="Copy code"]')).toBeNull();
  });

  it("linkifies bare URLs", async () => {
    await renderResolved("see https://example.com for more");
    const anchor = container!.querySelector("a");
    expect(anchor?.getAttribute("href")).toBe("https://example.com");
  });

  it("does not linkify local file references with .md extension", async () => {
    await renderResolved("open 2026-10-23.md for notes");
    expect(container!.querySelector("a")).toBeNull();
  });

  it("renders a re-mount of already-rendered text synchronously (cache)", async () => {
    await renderResolved("cached **hit**");
    act(() => root?.unmount());
    container?.remove();
    render("cached **hit**");
    expect(container!.querySelector("strong")?.textContent).toBe("hit");
  });
});
