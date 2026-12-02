import { describe, it, expect, afterEach, vi } from "vitest";
import { blockControls, flashControls, runBlockControl } from "../controls";

afterEach(() => document.body.replaceChildren());

/** A widget with two controls around a diagram that has one of its own. */
function widget(clicked: string[]) {
  document.body.innerHTML = `
    <div data-control-scope data-control-keys id="widget">
      <button data-block-control id="copy"><kbd data-control-key=""></kbd></button>
      <div data-control-scope id="diagram"><button data-block-control id="edit"></button></div>
      <button id="unseen"></button>
      <button data-block-control id="close"></button>
      <button data-block-control="choice" id="pro"></button>
    </div>`;
  for (const button of document.querySelectorAll("button")) {
    button.addEventListener("click", () => clicked.push(button.id));
  }
  return document.getElementById("widget")!;
}

describe("block controls", () => {
  it("numbers a scope's own controls in page order, not an inner scope's", () => {
    const scope = widget([]);
    expect(blockControls(scope).map((button) => button.id)).toEqual(["copy", "close"]);
    expect(blockControls(document.getElementById("diagram")!).map((button) => button.id)).toEqual(["edit"]);
  });

  it("runs the control at an index, as a click", () => {
    const clicked: string[] = [];
    const scope = widget(clicked);
    expect(runBlockControl(scope, { family: "", index: 1 })).toBe(true);
    expect(runBlockControl(scope, { family: "", index: 2 })).toBe(false);
    expect(runBlockControl(scope, { family: "choice", index: 0 })).toBe(true);
    expect(clicked).toEqual(["close", "pro"]);
  });

  it("now and then flashes a block's keycaps, each labelled with its chord, once the keys rest", () => {
    vi.useFakeTimers();
    const scope = widget([]);
    // The keys leaving first calls it off, as does a key going down.
    flashControls(scope);
    vi.advanceTimersByTime(100);
    scope.removeAttribute("data-control-keys");
    vi.advanceTimersByTime(1000);
    expect(scope.hasAttribute("data-control-flash")).toBe(false);
    scope.setAttribute("data-control-keys", "");
    flashControls(scope);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    vi.advanceTimersByTime(1000);
    expect(scope.hasAttribute("data-control-flash")).toBe(false);
    flashControls(scope);
    vi.advanceTimersByTime(600);
    expect(scope.hasAttribute("data-control-flash")).toBe(true);
    expect(document.querySelector("#copy [data-control-key]")!.getAttribute("data-control-key")).toMatch(/^(⌥|Alt\+)1$/);
    vi.advanceTimersByTime(2000);
    expect(scope.hasAttribute("data-control-flash")).toBe(false);
    // Not again so soon.
    flashControls(scope);
    expect(scope.hasAttribute("data-control-flash")).toBe(false);
    vi.useRealTimers();
  });
});
