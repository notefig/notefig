import { afterEach, describe, expect, it, vi } from "vitest";
import { createContextMenuPolicy } from "./context-menu";

let stop: (() => void) | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  stop?.();
  stop = null;
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

/** Right-click `target`; whether the webview's own menu would still open. */
function rightClick(target: Node, init: MouseEventInit = {}): boolean {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return !event.defaultPrevented;
}

function page(html: string): HTMLElement {
  document.body.innerHTML = html;
  stop = createContextMenuPolicy(window);
  return document.body;
}

describe("the right-click policy", () => {
  it("opens nothing on the app's chrome", () => {
    const body = page(`<div id="toolbar"><span>Files</span></div>`);
    expect(rightClick(body.querySelector("span")!)).toBe(false);
  });

  it("keeps the system's menu on editable text", () => {
    const body = page(
      `<input id="field" /><textarea id="area"></textarea><div contenteditable="true"><p id="para">Hello</p></div>`,
    );
    expect(rightClick(body.querySelector("#field")!)).toBe(true);
    expect(rightClick(body.querySelector("#area")!)).toBe(true);
    expect(rightClick(body.querySelector("#para")!)).toBe(true);
  });

  it("opens nothing on a non-editable island in the editor (a prompt card's buttons)", () => {
    const body = page(
      `<div contenteditable="true"><p>Text</p><div contenteditable="false"><span id="card">Run</span></div></div>`,
    );
    expect(rightClick(body.querySelector("#card")!)).toBe(false);
  });

  it("sees through a shadow root to the field or the selected text in it", () => {
    const body = page(`<div id="host"></div>`);
    const shadow = body.querySelector("#host")!.attachShadow({ mode: "open" });
    shadow.innerHTML = `<input id="rename" /><span id="line">const a = 1;</span><span id="gutter">12</span>`;
    const composed = { composed: true };
    expect(rightClick(shadow.querySelector("#rename")!, composed)).toBe(true);
    expect(rightClick(shadow.querySelector("#line")!, composed)).toBe(false);

    const range = document.createRange();
    range.selectNodeContents(shadow.querySelector("#line")!);
    window.getSelection()!.addRange(range);
    expect(rightClick(shadow.querySelector("#line")!, composed)).toBe(true);
    // Where the browser says where the selection is, the rest is chrome.
    expect(rightClick(shadow.querySelector("#gutter")!, composed)).toBe(false);
  });

  it("takes WebKit's collapsed-at-the-host shadow selection as covering the host", () => {
    const body = page(`<div id="host"></div><p id="outside">Other</p>`);
    const host = body.querySelector("#host")!;
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<span id="line">const a = 1;</span>`;
    // What WebKit reports with lines selected inside the shadow root.
    const collapsedAtHost = document.createRange();
    collapsedAtHost.setStart(host, 0);
    vi.spyOn(document, "getSelection").mockReturnValue({
      anchorNode: host,
      isCollapsed: true,
      rangeCount: 1,
      getRangeAt: () => collapsedAtHost,
      toString: () => "const a = 1;",
      removeAllRanges: () => {},
    } as unknown as Selection);
    expect(rightClick(shadow.querySelector("#line")!, { composed: true })).toBe(
      true,
    );
    expect(rightClick(body.querySelector("#outside")!)).toBe(false);
  });

  it("keeps it on selected text, not on text outside the selection", () => {
    const body = page(`<p id="picked">Picked words</p><p id="other">Other</p>`);
    const range = document.createRange();
    range.selectNodeContents(body.querySelector("#picked")!);
    window.getSelection()!.addRange(range);
    expect(rightClick(body.querySelector("#picked")!.firstChild!)).toBe(true);
    expect(rightClick(body.querySelector("#other")!)).toBe(false);
  });

  it("leaves a view's own menu alone, and Shift+right-click to the inspector", () => {
    const body = page(`<div id="row">notes.md</div>`);
    const row = body.querySelector("#row")!;
    let claimed = false;
    row.addEventListener("contextmenu", (event) => {
      claimed = true;
      event.preventDefault();
    });
    rightClick(row);
    expect(claimed).toBe(true);
    expect(rightClick(body, { shiftKey: true })).toBe(true);
  });

  it("stops when core tears it down", () => {
    const body = page(`<div id="toolbar"></div>`);
    stop!();
    stop = null;
    expect(rightClick(body.querySelector("#toolbar")!)).toBe(true);
  });
});
