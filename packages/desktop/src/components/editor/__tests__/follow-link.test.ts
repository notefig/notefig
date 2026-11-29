import { describe, it, expect, vi } from "vitest";
import { followLink, linkKind, type LinkFollower } from "../follow-link";

const where = { filePath: "/ws/docs/guide.md", basePath: "/ws" };

/** A follower over a workspace holding `files`, with every call spied. */
function follower(
  files: string[],
  { opens = true, headingFound = true } = {},
) {
  return {
    fs: {
      exists: vi.fn(async (paths: string[]) =>
        paths.map((path) => ({
          path,
          exists: files.includes(path),
          type: "file" as const,
        })),
      ),
    },
    ui: { openExternal: vi.fn(async () => {}) },
    tabs: { open: vi.fn(() => opens) },
    editors: { goTo: vi.fn(async () => headingFound) },
  } satisfies LinkFollower;
}

describe("linkKind", () => {
  it("tells external, same-document heading and file links apart", () => {
    expect(linkKind("https://example.com#top")).toBe("external");
    expect(linkKind("#setup")).toBe("heading");
    expect(linkKind("./web.md#setup")).toBe("file");
    expect(linkKind("web.md")).toBe("file");
  });
});

describe("followLink", () => {
  it("moves to a heading of the same document without opening a tab", async () => {
    const core = follower([]);
    expect(await followLink(core, "#3-screens", where)).toBe("followed");
    expect(core.editors.goTo).toHaveBeenCalledWith(where.filePath, {
      heading: "3-screens",
    });
    expect(core.tabs.open).not.toHaveBeenCalled();
  });

  it("reports a same-document heading that is not there", async () => {
    const core = follower([], { headingFound: false });
    expect(await followLink(core, "#nowhere", where)).toBe("heading-not-found");
  });

  it("opens a linked file at the heading its fragment names", async () => {
    const core = follower(["/ws/docs/web.md"]);
    expect(await followLink(core, "./web.md#install", where)).toBe("followed");
    expect(core.tabs.open).toHaveBeenCalledWith("/ws/docs/web.md", {
      intent: "new-tab",
    });
    expect(core.editors.goTo).toHaveBeenCalledWith("/ws/docs/web.md", {
      heading: "install",
    });
  });

  it("opens a linked file without a fragment and moves nowhere", async () => {
    const core = follower(["/ws/notes.md"]);
    expect(await followLink(core, "notes.md", where)).toBe("followed");
    expect(core.tabs.open).toHaveBeenCalledWith("/ws/notes.md", {
      intent: "new-tab",
    });
    expect(core.editors.goTo).not.toHaveBeenCalled();
  });

  it("reports a missing file, an unopenable one, and a missing heading", async () => {
    expect(await followLink(follower([]), "gone.md#x", where)).toBe(
      "file-not-found",
    );
    expect(
      await followLink(follower(["/ws/docs/a.md"], { opens: false }), "a.md", where),
    ).toBe("cannot-open");
    expect(
      await followLink(
        follower(["/ws/docs/a.md"], { headingFound: false }),
        "a.md#x",
        where,
      ),
    ).toBe("heading-not-found");
  });

  it("hands external links to the OS", async () => {
    const core = follower([]);
    expect(await followLink(core, "https://example.com", where)).toBe("followed");
    expect(core.ui.openExternal).toHaveBeenCalledWith("https://example.com");
  });

  it("opens a file whose name holds a # or %, as the page picker writes it", async () => {
    const core = follower(["/ws/docs/notes#draft.md", "/ws/docs/100%.md"]);
    expect(await followLink(core, "notes%23draft.md", where)).toBe("followed");
    expect(core.tabs.open).toHaveBeenCalledWith("/ws/docs/notes#draft.md", {
      intent: "new-tab",
    });
    expect(core.editors.goTo).not.toHaveBeenCalled();
    expect(await followLink(core, "100%25.md#top", where)).toBe("followed");
    expect(core.editors.goTo).toHaveBeenCalledWith("/ws/docs/100%.md", {
      heading: "top",
    });
  });

  it("decodes hand-written escapes and keeps a malformed one as typed", async () => {
    const core = follower(["/ws/docs/My Notes.md", "/ws/docs/50%.md"]);
    expect(await followLink(core, "My%20Notes.md", where)).toBe("followed");
    expect(await followLink(core, "50%.md", where)).toBe("followed");
  });
});
