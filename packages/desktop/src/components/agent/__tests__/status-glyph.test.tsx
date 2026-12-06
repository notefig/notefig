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
  const pulse = host.querySelector("[data-status-glyph] > span");
  return (
    pulse &&
    (pulse.classList.contains("animate-attention-pulse") ? "news" : "settle")
  );
}

describe("StatusGlyph's pulse", () => {
  it("rings once when a turn settles, even read as it does", () => {
    expect(show("running")).toBeNull();
    expect(show("done")).toBe("settle");
  });

  it("doesn't ring for what was already settled; news rings on", () => {
    root = undefined;
    expect(show("done")).toBeNull();
    expect(show("attention-bau")).toBe("news");
  });
});
