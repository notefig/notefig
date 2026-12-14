import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { defineModule, type Core } from "@notefig/core";
import { CoreProvider } from "@notefig/core/react";
import { CommandPalette } from "../command-palette";
import { ThemeProvider } from "../../theme-provider";
import { createTestCore } from "@/testing/test-core";
import { filesModuleOf, testWorkspaceFiles } from "@/testing/test-files";
import type { WorkspaceFiles } from "@/modules/files";
import { kvModule } from "@/modules/kv";
import { createFeedback, type FeedbackApi } from "@/modules/feedback";
import { workspacesModule } from "@/modules/workspaces";
import { editorsModule } from "@/modules/editors";
import { actionContextsModule } from "@/modules/action-contexts";
import { fileActions } from "../file-actions";
import { path as pathutil } from "@/utils/path";
import type { IPlatformAdapter } from "@/adapters/platform-adapter.interface";

// Real TanStack DB collections over a listing handed to them — file
// results come from the actual metadata collection through useFileSearch.
const adapter = {
  getMetadata: vi.fn(),
  readDirectory: vi.fn(),
};

const adapter2 = {
  getMetadata: vi.fn(),
  readDirectory: vi.fn(),
};

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const WS = "/ws-palette";
const WS2 = "/ws-palette-2";

let files: WorkspaceFiles;
let files2: WorkspaceFiles;
let testCore: Core;
let feedback: FeedbackApi;

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const openFile = vi.fn().mockReturnValue(true);
const openUsageSettings = vi.fn();

/** `core` with some of its members swapped (its getters kept). */
function withStubs(core: Core, stubs: Record<string, unknown>): Core {
  return new Proxy(core, {
    get: (target, key) =>
      typeof key === "string" && key in stubs
        ? stubs[key]
        : Reflect.get(target, key),
  });
}

function renderPalette(props: { activeTabId?: string } = {}) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      createElement(
        MemoryRouter,
        null,
        createElement(ThemeProvider, {
          defaultTheme: "light",
          children: createElement(CoreProvider, {
            // A real test core, with tab opens recorded instead of applied.
            core: withStubs(testCore, {
              tabs: { open: openFile },
            }),
            children: createElement(CommandPalette, {
              open: true,
              workspacePath: WS,
              onOpenChange: vi.fn(),
              onOpenUsageSettings: openUsageSettings,
              onNewFile: vi.fn(),
              ...props,
            }),
          }),
        }),
      ),
    );
  });
}

// The palette's CommandInput is a controlled React input — updates must go
// through the native value setter so React sees the change event.
async function typeQuery(text: string) {
  const input = document.querySelector("[cmdk-input]") as HTMLInputElement;
  expect(input).toBeTruthy();
  const setValue = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(input),
    "value",
  )?.set;
  await act(async () => {
    if (setValue) setValue.call(input, text);
    else input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function itemLabels(): string[] {
  return [...document.querySelectorAll("[cmdk-item]")].map(
    (el) => el.textContent ?? "",
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  openFile.mockReturnValue(true);
  adapter.getMetadata.mockResolvedValue({ succeeded: [], failed: [] });
  adapter.readDirectory.mockImplementation(async () => ({
    ok: true,
    value: [
      { path: `${WS}/archive`, type: "directory" as const },
      { path: `${WS}/notes.md`, type: "file" as const },
      { path: `${WS}/archive/old-notes.md`, type: "file" as const },
      { path: `${WS}/theme.md`, type: "file" as const },
      { path: `${WS}/binary.bin`, type: "file" as const },
    ],
  }));
  adapter2.getMetadata.mockResolvedValue({ succeeded: [], failed: [] });
  adapter2.readDirectory.mockImplementation(async () => ({
    ok: true,
    value: [
      { path: `${WS2}/shared.md`, type: "file" as const },
      { path: `${WS2}/project/other.md`, type: "file" as const },
    ],
  }));

  files = testWorkspaceFiles(WS, adapter);
  files2 = testWorkspaceFiles(WS2, adapter2);
  // The settings the palette reads persist through the kv store over the
  // test core's platform db.
  feedback = createFeedback({ supportUrl: "https://support.notefig.com" });
  testCore = createTestCore({
    modules: [
      kvModule,
      filesModuleOf([files, files2]),
      workspacesModule,
      editorsModule,
      actionContextsModule,
      defineModule({ name: "feedback", register: () => feedback }),
    ],
    platform: {
      gitHttp: { supported: false, request: vi.fn() },
      // The web's: no file manager to reveal in.
      ui: {} as IPlatformAdapter["ui"],
    },
  });
  testCore.boot();
  await testCore.workspace(WS).open();
  await files.collections.metadata.preload();
});

afterEach(async () => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  await testCore.dispose();
  files.dispose();
  files2.dispose();
  document.body.innerHTML = "";
});

describe("CommandPalette file search", () => {
  it("shows no file group for an empty query, then files for a filename query", async () => {
    renderPalette();
    await act(async () => {});
    expect(itemLabels().join("\n")).not.toContain("notes.md");

    await typeQuery("notes");
    const labels = itemLabels().join("\n");
    expect(labels).toContain("notes.md");
    // A nested file shows its parent folder after the name.
    expect(labels).toContain("old-notes.mdarchive");
    // binary.bin is refused by the canOpenFile filter and never listed.
    await typeQuery("binary");
    expect(itemLabels().join("\n")).not.toContain("binary.bin");
  });

  it("opens the selected file as a replace tab", async () => {
    renderPalette();
    await act(async () => {});
    await typeQuery("notes");
    const item = [...document.querySelectorAll("[cmdk-item]")].find((el) =>
      (el.textContent ?? "").includes("notes.md"),
    ) as HTMLElement;
    expect(item).toBeTruthy();
    await act(async () => {
      item.click();
    });
    expect(openFile).toHaveBeenCalledWith(`${WS}/notes.md`, {
      intent: "replace",
    });
  });

  it("still filters commands by label and keywords (cmdk default filter)", async () => {
    renderPalette();
    await act(async () => {});
    // Empty query: all commands visible, e.g. the file group's "New file".
    expect(itemLabels().join("\n")).toContain("New file");

    // "create" is only a keyword of New file/New folder, not a label.
    await typeQuery("create");
    const labels = itemLabels().join("\n");
    expect(labels).toContain("New file");
    expect(labels).not.toContain("Toggle theme");
  });

  it("lists matching commands above file results (Linear-style quick results)", async () => {
    renderPalette();
    await act(async () => {});
    await typeQuery("theme");
    const labels = itemLabels();
    const commandIndex = labels.findIndex((l) => l.includes("Toggle theme"));
    const fileIndex = labels.findIndex((l) => l.includes("theme.md"));
    expect(commandIndex).toBeGreaterThanOrEqual(0);
    expect(fileIndex).toBeGreaterThan(commandIndex);
  });
});

describe("CommandPalette file search across open workspaces", () => {
  beforeEach(async () => {
    await testCore.workspace(WS2).open();
    await files2.collections.metadata.preload();
  });

  it("shows files from the active workspace and other open workspaces", async () => {
    renderPalette();
    await act(async () => {});
    await typeQuery("other");
    const row = document.querySelector(
      `[cmdk-item][data-value="file-result:${WS2}/project/other.md"]`,
    );
    // Title, parent folder, then the workspace it lives in.
    expect(row?.textContent).toBe(`other.mdproject${pathutil.basename(WS2)}`);
  });

  it("names no workspace while every result is from the active one", async () => {
    renderPalette();
    await act(async () => {});
    await typeQuery("notes");
    expect(itemLabels().join("\n")).not.toContain(pathutil.basename(WS2));
  });
});

describe("CommandPalette file search updates with the input", () => {
  it("lists files on the same keystroke as the commands", async () => {
    renderPalette();
    await act(async () => {});
    await typeQuery("notes");
    expect(itemLabels().join("\n")).toContain("notes.md");
  });

  it("drops file results on the keystroke that stops matching", async () => {
    renderPalette();
    await act(async () => {});
    await typeQuery("notes");
    await typeQuery("notesx");
    expect(itemLabels().join("\n")).not.toContain("notes.md");
    await typeQuery("");
    expect(itemLabels().join("\n")).not.toContain("notes.md");
  });
});

describe("CommandPalette help commands", () => {
  it("opens the feedback dialog from Send Feedback", async () => {
    renderPalette();
    await act(async () => {});
    await typeQuery("feedback");
    const item = [...document.querySelectorAll("[cmdk-item]")].find((el) =>
      (el.textContent ?? "").includes("Send Feedback"),
    ) as HTMLElement;
    await act(async () => {
      item.click();
    });
    expect(feedback.isOpen()).toBe(true);
  });
});

describe("CommandPalette settings commands", () => {
  it("opens usage settings from the Open usage command", async () => {
    renderPalette();
    await act(async () => {});
    await typeQuery("usage");
    const item = [...document.querySelectorAll("[cmdk-item]")].find((el) =>
      (el.textContent ?? "").includes("Open usage"),
    ) as HTMLElement;
    expect(item).toBeTruthy();
    await act(async () => {
      item.click();
    });
    expect(openUsageSettings).toHaveBeenCalled();
  });
});

describe("CommandPalette contexts", () => {
  const NOTES = `${WS}/notes.md`;
  const edit = vi.fn();

  /** What a file tab registers while it is up (`tab-types.tsx`). */
  function registerFileTab(path: string) {
    testCore.actionContexts.register(path, {
      name: pathutil.basename(path),
      actions: () => fileActions(testCore, path, { tree: { root: WS, edit } }),
    });
  }

  function item(label: string) {
    return [...document.querySelectorAll("[cmdk-item]")].find(
      (el) => el.textContent === label,
    ) as HTMLElement | undefined;
  }

  beforeEach(() => {
    registerFileTab(NOTES);
    registerFileTab(`${WS}/theme.md`);
  });

  it("leads with the tab in front's actions, and no other tab's", async () => {
    renderPalette({ activeTabId: NOTES });
    await act(async () => {});
    const labels = itemLabels();
    expect(labels[0]).toBe("notes.mdCopy path");
    expect(
      labels.findIndex((label) => label.includes("New file")),
    ).toBeGreaterThan(0);
    expect(labels.join("\n")).not.toContain("theme.mdCopy path");
  });

  it("finds a context's action by the context's name and the action's", async () => {
    renderPalette({ activeTabId: NOTES });
    await act(async () => {});
    await typeQuery("notes copy");
    expect(itemLabels()).toContain("notes.mdCopy path");
    expect(itemLabels().join("\n")).not.toContain("New file");
  });

  it("copies the tab's path", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPalette({ activeTabId: NOTES });
    await act(async () => {});
    await act(async () => item("notes.mdCopy path")!.click());
    expect(writeText).toHaveBeenCalledWith(NOTES);
  });

  it("renames and deletes through the file tree, where it can", async () => {
    renderPalette({ activeTabId: NOTES });
    await act(async () => {});
    await act(async () => item("notes.mdRename")!.click());
    expect(edit).toHaveBeenLastCalledWith({ type: "renaming", path: NOTES });
    await act(async () => item("notes.mdDelete")!.click());
    expect(edit).toHaveBeenLastCalledWith({
      type: "deleting",
      path: NOTES,
      itemType: "file",
    });
  });

  it("offers no tree edits for a file outside the sidebar's workspace", async () => {
    registerFileTab(`${WS2}/shared.md`);
    renderPalette({ activeTabId: `${WS2}/shared.md` });
    await act(async () => {});
    expect(item("shared.mdCopy path")).toBeTruthy();
    expect(item("shared.mdRename")).toBeUndefined();
  });
});
