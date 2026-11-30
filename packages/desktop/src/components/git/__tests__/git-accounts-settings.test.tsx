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
const account = (login: string, more: Partial<GitAccount> = {}): GitAccount => ({
  host: "github.com",
  source: "account",
  login,
  isDefault: false,
  rejected: false,
  ...more,
});

async function render(initial: GitAccount[]) {
  let accounts = initial;
  /** Rust's order: the default first on each host. */
  const ordered = () => accounts.map((a, i) => ({ ...a, isDefault: accounts.findIndex((b) => b.host === a.host) === i }));
  const credentials = {
    supported: true,
    accounts: vi.fn(async () => ordered()),
    refreshAccounts: vi.fn(async () => ordered()),
    addAccount: vi.fn(async (host: string) => {
      accounts = [...accounts, account("pasted", { host })];
      return ordered();
    }),
    removeAccount: vi.fn(async (host: string, login: string) => {
      accounts = accounts.filter((a) => !(a.host === host && a.login === login));
      return ordered();
    }),
    setDefaultAccount: vi.fn(async (host: string, login: string) => {
      const chosen = accounts.find((a) => a.host === host && a.login === login)!;
      accounts = [chosen, ...accounts.filter((a) => a !== chosen)];
      return ordered();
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

const hostGroup = (host: string) => document.querySelector<HTMLElement>(`[data-git-host="${host}"]`)!;
const rows = (host: string) =>
  [...hostGroup(host).querySelectorAll<HTMLElement>("[data-git-account]")].map((row) => row.textContent);
const buttonIn = (el: HTMLElement | Document, label: string) =>
  [...el.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  )!;
const click = async (el: HTMLElement | Document, label: string) => {
  await act(async () => buttonIn(el, label).click());
  await settle();
};
/** Open an account's menu (Radix opens it on pointerdown). */
const openMenu = (login: string) =>
  act(async () => {
    buttonIn(document, `${login} options`).dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  });
const paste = async (el: HTMLElement, token: string) => {
  const input = el.querySelector<HTMLInputElement>('input[type="password"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, token);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("Settings → Git accounts", () => {
  it("lists every account on each host, the default first and marked, with where its token comes from", async () => {
    await render([
      account("ada"),
      account("ada-work", { source: "github-cli" }),
      account("old", { host: "gitlab.com", rejected: true }),
    ]);
    expect(rows("github.com")).toEqual(["aadaDefaultAdded in Notefig", "aada-workFrom the GitHub CLI"]);
    expect(rows("gitlab.com")).toEqual(["ooldDefaultGitLab refused this account's token. Remove it and add a new one."]);
    // Only an account added here has a menu: the tools' are the tools' to change.
    expect(buttonIn(document, "ada options")).toBeDefined();
    expect(buttonIn(document, "ada-work options")).toBeUndefined();
  });

  it("adds another account on a host with a pasted token", async () => {
    const { credentials } = await render([account("ada")]);
    await click(hostGroup("github.com"), "Add account");
    await paste(hostGroup("github.com"), "ghp_x");
    await click(hostGroup("github.com"), "Save");
    expect(credentials.addAccount).toHaveBeenCalledWith("github.com", "ghp_x");
    expect(rows("github.com")).toEqual(["aadaDefaultAdded in Notefig", "ppastedAdded in Notefig"]);
  });

  it("makes another account the default, and removes one", async () => {
    const { credentials } = await render([account("ada"), account("ada-work")]);
    await openMenu("ada-work");
    await click(document, "Make default");
    expect(credentials.setDefaultAccount).toHaveBeenCalledWith("github.com", "ada-work");
    expect(rows("github.com")[0]).toContain("ada-workDefault");

    await openMenu("ada");
    await click(document, "Remove");
    expect(credentials.removeAccount).toHaveBeenCalledWith("github.com", "ada");
    expect(rows("github.com")).toEqual(["aada-workDefaultAdded in Notefig"]);
  });

  it("says why the host refused a token, and keeps the form for another", async () => {
    const { credentials } = await render([]);
    expect(hostGroup("gitlab.com").textContent).toContain("No accounts.");
    // Each host names its own CLI's sign-in.
    expect(hostGroup("gitlab.com").querySelector("code")?.textContent).toBe("glab auth login");
    vi.mocked(credentials.addAccount).mockRejectedValueOnce(new Error("GitLab didn't accept that token."));
    await click(hostGroup("gitlab.com"), "Add account");
    await paste(hostGroup("gitlab.com"), "nope");
    await click(hostGroup("gitlab.com"), "Save");
    expect(hostGroup("gitlab.com").textContent).toContain("GitLab didn't accept that token.");
    expect(hostGroup("gitlab.com").querySelector('input[type="password"]')).not.toBeNull();
  });

  it("checks again for a sign-in made outside Notefig, looking up every remote's credential afresh", async () => {
    const { credentials, core } = await render([]);
    const version = core.gitAccounts.version();
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Check again"]')!.click());
    await settle();
    expect(credentials.refreshAccounts).toHaveBeenCalledTimes(1);
    expect(core.gitAccounts.version()).toBeGreaterThan(version);
  });
});
