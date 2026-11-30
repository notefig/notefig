import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CoreProvider } from "@notefig/core/react";
import "@/utils/intl";
import { createTestCore } from "@/testing/test-core";
import type { CredentialsSurface, GitAccount } from "@/adapters/platform-adapter.interface";
import { SettingsSection } from "@/components/editor/settings-section";
import { gitAccountsModule } from "@/modules/git-accounts";
import { GitAccountsSettings } from "../git-accounts-settings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function render(initial: GitAccount[]) {
  let accounts = initial;
  const credentials = {
    supported: true,
    accounts: vi.fn(async () => accounts),
    setAccount: vi.fn(async (host: string) => {
      accounts = accounts.map((a) => (a.host === host ? { host, source: "account", login: "pasted", rejected: false } : a));
      return accounts.find((a) => a.host === host)!;
    }),
    deleteAccount: vi.fn(async (host: string) => {
      accounts = accounts.map((a) => (a.host === host ? { host, source: null, login: null, rejected: false } : a));
      return accounts.find((a) => a.host === host)!;
    }),
  } as unknown as CredentialsSurface;
  const core = createTestCore({ modules: [gitAccountsModule], platform: { credentials, ui: { openExternal: vi.fn() } as never } });
  await core.boot();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(CoreProvider, {
          core,
          children: createElement(SettingsSection, { id: "git-accounts", title: "Git accounts", children: createElement(GitAccountsSettings) }),
        }),
      ),
    ),
  );
  await settle();
  await settle();
  return { credentials, core };
}

const row = (host: string) => document.querySelector<HTMLElement>(`[data-git-account="${host}"]`)!;
const buttonIn = (el: HTMLElement, label: string) =>
  [...el.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label)!;
const click = async (el: HTMLElement, label: string) => {
  await act(async () => buttonIn(el, label).click());
  await settle();
};

describe("Settings → Git accounts", () => {
  it("shows who you are on each host, and through what", async () => {
    await render([
      { host: "github.com", source: "github-cli", login: "ada", rejected: false },
      { host: "gitlab.com", source: "account", login: "ada", rejected: true },
    ]);
    expect(row("gitlab.com").textContent).toContain("GitLab refused this sign-in.");
    expect(row("github.com").textContent).toContain("Signed in as ada, through the GitHub CLI.");
    expect(buttonIn(row("github.com"), "Use a token…")).toBeDefined();
    expect(buttonIn(row("gitlab.com"), "Remove token")).toBeDefined();
  });

  it("signs in with a pasted token, and removes it again", async () => {
    const { credentials } = await render([{ host: "gitlab.com", source: null, login: null, rejected: false }]);
    await click(row("gitlab.com"), "Add token…");
    const input = row("gitlab.com").querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "glpat-x");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(row("gitlab.com"), "Save");
    expect(credentials.setAccount).toHaveBeenCalledWith("gitlab.com", "glpat-x");
    // Every change is read again: the row now says so.
    expect(row("gitlab.com").textContent).toContain("Signed in as pasted, with a token you added.");

    await click(row("gitlab.com"), "Remove token");
    expect(credentials.deleteAccount).toHaveBeenCalledWith("gitlab.com");
    expect(row("gitlab.com").textContent).toContain("Not signed in.");
  });

  it("says why the host refused a token, and keeps the form for another", async () => {
    const { credentials } = await render([{ host: "github.com", source: null, login: null, rejected: false }]);
    vi.mocked(credentials.setAccount).mockRejectedValueOnce(new Error("GitHub didn't accept that token."));
    await click(row("github.com"), "Add token…");
    const input = row("github.com").querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "nope");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(row("github.com"), "Save");
    expect(row("github.com").textContent).toContain("GitHub didn't accept that token.");
    expect(row("github.com").textContent).toContain("Not signed in.");
  });

  it("checks again for a sign-in made outside Notefig", async () => {
    const { credentials } = await render([{ host: "github.com", source: null, login: null, rejected: false }]);
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Check again"]')!.click());
    await settle();
    expect(credentials.accounts).toHaveBeenCalledTimes(2);
  });
});
