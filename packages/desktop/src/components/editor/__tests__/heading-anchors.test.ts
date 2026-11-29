import { describe, it, expect, afterEach } from "vitest";
import { Editor } from "@tiptap/core";
import { editorExtensions } from "../tiptap-editor-kit";
import {
  findHeadingAnchor,
  headingSlug,
  splitHref,
} from "../heading-anchors";

const editors: Editor[] = [];

function docFor(markdown: string) {
  const editor = new Editor({ extensions: editorExtensions, content: markdown });
  editors.push(editor);
  return editor.state.doc;
}

/** The text of the heading an anchor lands on. */
function headingAt(markdown: string, fragment: string): string | null {
  const doc = docFor(markdown);
  const pos = findHeadingAnchor(doc, fragment);
  return pos === null ? null : doc.nodeAt(pos)!.textContent;
}

afterEach(() => {
  editors.forEach((e) => e.destroy());
  editors.length = 0;
});

describe("headingSlug", () => {
  // Anchors from a real README's table of contents (the MET-264 report).
  it.each([
    ["CrossPoint User Guide", "crosspoint-user-guide"],
    ["1. Hardware Overview", "1-hardware-overview"],
    ["2. Power & Startup", "2-power--startup"],
    ["Frontlight (X4 Pro and Paper Mono)", "frontlight-x4-pro-and-paper-mono"],
    ["3.6.6 Web Settings (Wi-Fi + OPDS)", "366-web-settings-wi-fi--opds"],
    [
      "Option A: CrossPoint Sync Server (sync.crosspointreader.com, default)",
      "option-a-crosspoint-sync-server-synccrosspointreadercom-default",
    ],
  ])("slugs %j as GitHub does", (text, slug) => {
    expect(headingSlug(text)).toBe(slug);
  });

  it("keeps non-Latin letters and underscores", () => {
    expect(headingSlug("Café Ünïcode_x")).toBe("café-ünïcode_x");
    expect(headingSlug("日本語 見出し")).toBe("日本語-見出し");
  });
});

describe("findHeadingAnchor", () => {
  const readme = [
    "# Guide",
    "",
    "- [Setup](#setup)",
    "",
    "## Setup",
    "",
    "Text.",
    "",
    "### Notes",
    "",
    "## Usage",
    "",
    "### Notes",
    "",
    "## Notes 1",
  ].join("\n");

  it("finds the heading a fragment names", () => {
    expect(headingAt(readme, "setup")).toBe("Setup");
    expect(headingAt(readme, "usage")).toBe("Usage");
  });

  it("numbers repeated headings in document order", () => {
    const doc = docFor(readme);
    const first = findHeadingAnchor(doc, "notes")!;
    const second = findHeadingAnchor(doc, "notes-1")!;
    expect(doc.nodeAt(first)!.textContent).toBe("Notes");
    expect(doc.nodeAt(second)!.textContent).toBe("Notes");
    expect(second).toBeGreaterThan(first);
    // GitHub skips a suffix that a literal heading already took.
    expect(headingAt(readme, "notes-1-1")).toBe("Notes 1");
  });

  it("matches percent-encoded and mixed-case fragments", () => {
    const doc = "# Café au lait\n\n## Setup";
    expect(headingAt(doc, "caf%C3%A9-au-lait")).toBe("Café au lait");
    expect(headingAt(doc, "Setup")).toBe("Setup");
  });

  it("returns null for a missing or empty anchor", () => {
    expect(headingAt(readme, "nowhere")).toBeNull();
    expect(headingAt(readme, "")).toBeNull();
    expect(headingAt("# 100%", "100%")).toBeNull();
  });
});

describe("splitHref", () => {
  it("splits the file part from the fragment", () => {
    expect(splitHref("#setup")).toEqual({ path: "", fragment: "setup" });
    expect(splitHref("./docs/web.md#install")).toEqual({
      path: "./docs/web.md",
      fragment: "install",
    });
    expect(splitHref("notes.md")).toEqual({ path: "notes.md", fragment: "" });
  });
});
