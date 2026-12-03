import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineModule } from "@notefig/core";
import { CoreProvider } from "@notefig/core/react";
import "@/utils/intl";
import { createTestCore } from "@/testing/test-core";
import type { ProjectSettings, ProjectSettingsApi } from "@/modules/project-settings";
import { ProjectGeneralSettings } from "../project-general-settings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function render(saved: ProjectSettings, revealInFolder?: (path: string) => Promise<void>) {
  const projectSettings: ProjectSettingsApi = { read: vi.fn(async () => saved), update: vi.fn(async () => {}) };
  const core = createTestCore({
    modules: [defineModule({ name: "projectSettings", register: () => projectSettings })],
    platform: { ui: { revealInFolder } as never },
  });
  await core.boot();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(CoreProvider, { core, children: createElement(ProjectGeneralSettings, { workspacePath: "/work/notes" }) }),
      ),
    ),
  );
  await settle();
  return { projectSettings, text: () => host.textContent ?? "" };
}

const button = (label: string) => [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === label);

describe("a project's General settings", () => {
  it("says where the project is, and shows it in its folder where the platform can", async () => {
    const reveal = vi.fn(async () => {});
    const { text } = await render({}, reveal);
    expect(text()).toContain("/work/notes");
    await act(async () => button("Show in folder")!.click());
    expect(reveal).toHaveBeenCalledWith("/work/notes");
    act(() => root?.unmount());

    await render({});
    expect(button("Show in folder")).toBeUndefined();
  });

  it("writes the text direction to the project's config, for everyone who opens it", async () => {
    const { projectSettings } = await render({ settings: { direction: "rtl" } });
    const trigger = document.querySelector<HTMLElement>('[aria-label="Text direction"]')!;
    expect(trigger.textContent).toBe("Right to Left");
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const ltr = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === "Left to Right")!;
    await act(async () => {
      ltr.focus();
      ltr.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(projectSettings.update).toHaveBeenCalledWith("/work/notes", { settings: { direction: "ltr" } });
  });
});
