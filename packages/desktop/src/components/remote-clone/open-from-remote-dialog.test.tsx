import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineModule } from "@notefig/core";
import { CoreProvider } from "@notefig/core/react";
import "@/utils/intl";
import { createTestCore } from "@/testing/test-core";
import type { CredentialsSurface, HostListing } from "@/adapters/platform-adapter.interface";
import { gitAccountsModule } from "@/modules/git-accounts";
import { kvModule } from "@/modules/kv";
import { workspacesModule } from "@/modules/workspaces";
import { INITIAL_SYNC_STATE, type SyncState, type WorkspaceSync } from "@/modules/sync";
import { SignInNeeded, type CloneJob, type RemoteClone } from "@/modules/remote-clone";
import { OpenFromRemoteDialog } from "./open-from-remote-dialog";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const PARENT = "/Users/ada/Documents/Notefig";
const notes = { host: "github.com", fullName: "ada/notes", url: "https://github.com/ada/notes.git", private: true, defaultBranch: "main", sizeKb: 10, account: "ada" };
const client = { ...notes, fullName: "acme/handbook", url: "https://github.com/acme/handbook.git", account: "ada-work" };
const accounts = [
  { host: "github.com", source: "account", login: "ada", isDefault: true, rejected: false },
  { host: "github.com", source: "account", login: "ada-work", isDefault: false, rejected: false },
];
const big = { ...notes, fullName: "ada/big", url: "https://github.com/ada/big.git", sizeKb: 900_000 };

function job(): CloneJob & { finish(): void; fail(error: Error): void } {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => ((finish = resolve), (fail = reject)));
  return { progress: () => null, subscribe: () => () => {}, cancel: vi.fn(), done, finish, fail };
}

async function render({ hosts = [{ host: "github.com", repos: [notes, big] }] as HostListing[] } = {}) {
  let open = true;
  const listeners = new Set<() => void>();
  const running = job();
  const remoteClone: RemoteClone = {
    available: true,
    isOpen: () => open,
    subscribe: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    open: () => {
      open = true;
      listeners.forEach((l) => l());
    },
    close: vi.fn(() => {
      open = false;
      listeners.forEach((l) => l());
    }),
    defaultParent: async () => PARENT,
    branches: vi.fn(async () => ({ head: "main", branches: ["drafts", "main"] })),
    checkDest: vi.fn(async () => null),
    start: vi.fn(() => running),
  };
  const credentials = {
    supported: true,
    hostRepos: vi.fn(async () => hosts),
    accounts: vi.fn(async () => accounts),
    setRemoteAccount: vi.fn(async () => {}),
  } as unknown as CredentialsSurface;
  const sync = { state: (): SyncState => ({ ...INITIAL_SYNC_STATE, setup: "ask" }), whenReady: async () => {}, turnOn: vi.fn(async () => {}) };
  const core = createTestCore({
    modules: [
      gitAccountsModule,
      kvModule,
      workspacesModule,
      defineModule({ name: "remoteClone", register: () => remoteClone }),
      defineModule({ name: "sync", workspace: { create: () => sync as unknown as WorkspaceSync } }),
    ],
    platform: { credentials, ui: { pickDirectory: vi.fn(async () => "/Volumes/Work") } as never },
  });
  await core.boot();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(CoreProvider, { core, children: createElement(OpenFromRemoteDialog) })),
    ),
  );
  await settle();
  return { remoteClone, running, sync, core, credentials };
}

const settle = (ms = 0) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) => {
  await act(async () => button(label)!.click());
  await settle();
};
/** A row of the user's repositories, by name. */
const pick = async (fullName: string) => {
  const row = [...document.querySelectorAll<HTMLElement>("[data-testid=host-repos] button")].find((b) => b.textContent?.startsWith(fullName));
  await act(async () => row!.click());
  await settle();
};
const urlInput = () => document.querySelector<HTMLInputElement>("#remote-clone-url")!;
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("Open from Remote", () => {
  it("picks one of the user's repositories, reads its branches, and clones it under Documents/Notefig", async () => {
    const { remoteClone, running, sync } = await render();
    expect(text()).toContain("ada/notes");
    await type(urlInput(), "big");
    expect(text()).not.toContain("ada/notes");
    await type(urlInput(), "not");
    await pick("ada/notes");

    expect(remoteClone.branches).toHaveBeenCalledWith(notes.url, `${PARENT}/notes`);
    expect(text()).toContain(`Saves to ${PARENT}/notes`);
    // Signing in is Git accounts' business, never this dialog's.
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(document.querySelector('[aria-label="Branch"]')?.textContent).toBe("main");

    await click("Open");
    expect(remoteClone.start).toHaveBeenCalledWith({ url: notes.url, branch: "main", dest: `${PARENT}/notes`, shallow: false });
    expect(document.querySelector("[data-testid=cloning]")?.textContent).toContain("Cloning github.com/ada/notes");

    running.finish();
    await settle();
    expect(remoteClone.close).toHaveBeenCalled();
    // A project that syncs syncs here.
    await vi.waitFor(() => expect(sync.turnOn).toHaveBeenCalled());
  });

  it("signs a repository from another account in as that account, and names the account in the list", async () => {
    const { remoteClone, credentials } = await render({ hosts: [{ host: "github.com", repos: [notes, client] }] });
    const row = [...document.querySelectorAll<HTMLElement>("[data-testid=host-repos] button")].find((b) => b.textContent?.startsWith("acme/handbook"));
    expect(row?.textContent).toContain("ada-work · github.com");
    await pick("acme/handbook");
    expect(credentials.setRemoteAccount).toHaveBeenCalledWith(client.url, "ada-work");
    // Read again once the account is chosen.
    await vi.waitFor(() => expect(remoteClone.branches).toHaveBeenCalledTimes(2));

    vi.mocked(credentials.setRemoteAccount).mockClear();
    await type(urlInput(), "");
    await pick("ada/notes");
    expect(credentials.setRemoteAccount).not.toHaveBeenCalled();
  });

  it("clones a big repository with its latest commit only, into a folder the user picks", async () => {
    const { remoteClone } = await render();
    await pick("ada/big");
    await click("Change…");
    expect(text()).toContain("Saves to /Volumes/Work/big");
    await click("Open");
    expect(remoteClone.start).toHaveBeenCalledWith(expect.objectContaining({ dest: "/Volumes/Work/big", shallow: true }));
  });

  it("reads a pasted address once typing stops, and sends a sign-in to Git accounts", async () => {
    const { remoteClone, core } = await render({ hosts: [] });
    vi.mocked(remoteClone.branches).mockRejectedValueOnce(new SignInNeeded("Sign in to gitlab.com to read gitlab.com/team/wiki."));
    await type(urlInput(), "https://gitlab.com/team/wiki.git");
    expect(remoteClone.branches).not.toHaveBeenCalled();
    await settle(450);
    await settle();
    expect(text()).toContain("Sign in to gitlab.com to read gitlab.com/team/wiki.");
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(button("Open")).toHaveProperty("disabled", true);

    await click("Open Git accounts");
    expect(remoteClone.close).toHaveBeenCalled();
    expect(new URLSearchParams(core.url.search()).get("settings")).toBe("git-accounts");
  });

  it("reads the branches again once the user signs in elsewhere", async () => {
    const { remoteClone, core } = await render({ hosts: [] });
    vi.mocked(remoteClone.branches).mockRejectedValueOnce(new SignInNeeded("Sign in to gitlab.com to read gitlab.com/team/wiki."));
    await type(urlInput(), "https://gitlab.com/team/wiki.git");
    await settle(450);
    await settle();
    expect(button("Open")).toHaveProperty("disabled", true);
    await act(async () => core.hooks.emit("git:credentials-changed", { host: "gitlab.com" }));
    await settle();
    expect(remoteClone.branches).toHaveBeenCalledTimes(2);
    expect(button("Open")).toHaveProperty("disabled", false);
  });

  it("won't clone over a folder that exists, and shows why a clone failed", async () => {
    const { remoteClone, running } = await render();
    vi.mocked(remoteClone.checkDest).mockResolvedValueOnce(`${PARENT}/notes already exists. Pick another folder.`);
    await pick("ada/notes");
    expect(text()).toContain("already exists");
    expect(button("Open")).toHaveProperty("disabled", true);

    await click("Change…");
    await click("Open");
    running.fail(new Error("Couldn't reach github.com."));
    await settle();
    expect(text()).toContain("Couldn't reach github.com.");
    expect(button("Open")).toBeDefined();
  });

  it("stops the clone when cancelled", async () => {
    const { remoteClone, running } = await render();
    await pick("ada/notes");
    await click("Open");
    await click("Cancel");
    expect(remoteClone.close).toHaveBeenCalled();
    expect(running.cancel).toHaveBeenCalled();
  });
});
