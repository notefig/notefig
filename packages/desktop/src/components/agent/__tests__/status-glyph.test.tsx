import { afterEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { StatusGlyph, type StatusGlyphState } from "../status-glyph";

let root: Root | undefined;
const host = document.createElement("div");
afterEach(() => act(() => root?.unmount()));

function show(state: StatusGlyphState) {
  act(() => {
    root ??= createRoot(host);
    root.render(createElement(StatusGlyph, { state }));
  });
  return host.querySelector(
    "[data-status-glyph] > span.animate-attention-pulse",
  );
}

describe("StatusGlyph's pulse", () => {
  it("plays when a turn settles, even read as it does", () => {
    expect(show("running")).toBeNull();
    expect(show("done")).not.toBeNull();
  });

  it("doesn't play for what was already settled, and does for news", () => {
    root = undefined;
    expect(show("done")).toBeNull();
    expect(show("attention-bau")).not.toBeNull();
  });
});
