import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineModule, type Core } from "@notefig/core";
import { CoreProvider } from "@notefig/core/react";
import { SettingsModal } from "../settings-modal";
import { ThemeProvider } from "../../theme-provider";
import { createTestCore, memoryUrlState } from "@/testing/test-core";
import { kvModule } from "@/modules/kv";
import { workspacesModule } from "@/modules/workspaces";
import { gitAccountsModule } from "@/modules/git-accounts";
import { createFeedback } from "@/modules/feedback";
import "@/utils/intl";

vi.mock("@/components/agent/harness-settings", () => ({
  HarnessSettings: () => null,
}));

vi.mock("@/components/agent/usage-settings", () => ({
  UsageSettings: () => null,
}));

// A project's sections, standing in: which project each renders for.
vi.mock("@/components/project/project-general-settings", () => ({
  ProjectGeneralSettings: ({ workspacePath }: { workspacePath: string }) =>
    createElement("p", { "data-general-for": workspacePath }),
}));

vi.mock("@/components/sync/sync-settings", () => ({
  SyncSettings: ({ workspacePath }: { workspacePath: string }) =>
    createElement("p", { "data-sync-for": workspacePath }),
}));

vi.mock("@/components/app-updater", () => ({
  useAppUpdater: () => ({
    status: "idle",
    progress: { downloaded: 0, total: null },
    error: null,
    flow: "download",
    checkForUpdate: vi.fn(),
  }),
  relaunchApp: vi.fn(),
  startDownloadWithToastPromise: vi.fn(),
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let testCore: Core;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

function createSettingsCore(initialSearch: string) {
  return createTestCore({
    url: memoryUrlState(initialSearch),
    // No credentials here: Git accounts says it needs the desktop app.
    platform: { credentials: { supported: false } as never },
    modules: [
      kvModule,
      workspacesModule,
      gitAccountsModule,
      defineModule({
        name: "feedback",
        register: () =>
          createFeedback({ supportUrl: "https://support.notefig.com" }),
      }),
    ],
  });
}

beforeEach(() => {
  testCore = createSettingsCore("");
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
  document.body.innerHTML = "";
});

function renderWithSettingsModal(initialSearch = "") {
  // The app's URL state is core's `url`, not the router's.
  testCore = createSettingsCore(initialSearch);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root!.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          MemoryRouter,
          { initialEntries: [`/${initialSearch}`] },
          createElement(ThemeProvider, {
            defaultTheme: "light",
            children: createElement(CoreProvider, {
              core: testCore,
              children: createElement(
                "div",
                null,
                createElement(SettingsModal, {
                  direction: "ltr",
                  onFocusTab: () => true,
                }),
              ),
            }),
          }),
        ),
      ),
    );
  });
}

function currentParams(): string {
  return testCore.use("url").search().replace(/^\?/, "");
}

describe("SettingsModal shortcuts", () => {
  it("opens the Usage section on Cmd/Ctrl+Shift+U while keeping existing params", async () => {
    renderWithSettingsModal("?sidebar=collapsed");

    document.body.focus();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "u",
          code: "KeyU",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
    });

    expect(currentParams()).toContain("sidebar=collapsed");
    expect(currentParams()).toContain("settings=usage");
  });

  it("still opens Usage when no other params are present", async () => {
    renderWithSettingsModal("");

    document.body.focus();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "u",
          code: "KeyU",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
    });

    expect(currentParams()).toBe("settings=usage");
  });
});

describe("SettingsModal project settings", () => {
  const shown = () => document.querySelector("[data-general-for]")?.getAttribute("data-general-for");

  it("shows the focused project's settings, and any other open project's once picked", async () => {
    renderWithSettingsModal("?settings=project");
    await act(async () => {
      await testCore.boot();
      await testCore.workspace("/work/beta").open();
      await testCore.workspace("/work/alpha").open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(shown()).toBe("/work/alpha");
    expect(document.querySelector("[data-sync-for]")?.getAttribute("data-sync-for")).toBe("/work/alpha");

    const picker = document.querySelector<HTMLElement>("[data-settings-project-picker]")!;
    expect(picker.textContent).toBe("alpha");
    await act(async () => {
      picker.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false, pointerType: "mouse" }));
    });
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((option) => option.textContent)).toEqual(["alpha", "beta"]);
    await act(async () => options[1].click());
    expect(shown()).toBe("/work/beta");
    expect(document.querySelector("[data-settings-project]")?.getAttribute("data-settings-project")).toBe("/work/beta");
    // One index entry, whichever project shows.
    const index = [...document.querySelectorAll("button")].map((button) => button.textContent);
    expect(index.filter((label) => label === "Project settings")).toHaveLength(1);
  });

  it("names the one open project without a picker", async () => {
    renderWithSettingsModal("?settings=project");
    await act(async () => {
      await testCore.boot();
      await testCore.workspace("/work/alpha").open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(shown()).toBe("/work/alpha");
    expect(document.querySelector("[data-settings-project-picker]")).toBeNull();
    expect(document.querySelector('[data-settings-section="project"]')?.textContent).toContain("alpha");
  });
});
