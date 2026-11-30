import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineModule } from "@notefig/core";
import { CoreProvider } from "@notefig/core/react";
import "@/utils/intl";
import { createTestCore } from "@/testing/test-core";
import type { CredentialStatus, CredentialsSurface, HostListing } from "@/adapters/platform-adapter.interface";
import { kvModule } from "@/modules/kv";
import { workspacesModule } from "@/modules/workspaces";
import { INITIAL_SYNC_STATE, type SyncState, type WorkspaceSync } from "@/modules/sync";
import type { CloneJob, RemoteClone } from "./remote-clone";
import { OpenFromRemoteDialog } from "./react";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const PARENT = "/Users/ada/Documents/Notefig";
const notes = { host: "github.com", fullName: "ada/notes", url: "https://github.com/ada/notes.git", private: true, defaultBranch: "main", sizeKb: 10 };
const big = { ...notes, fullName: "ada/big", url: "https://github.com/ada/big.git", sizeKb: 900_000 };
const ada: CredentialStatus = { source: "git", username: "ada" };

function job(): CloneJob & { finish(): void; fail(error: Error): void } {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => ((finish = resolve), (fail = reject)));
  return { progress: () => null, subscribe: () => () => {}, cancel: vi.fn(), done, finish, fail };
}

async function render({ hosts = [{ host: "github.com", repos: [notes, big] }] as HostListing[], credential = ada as CredentialStatus | null } = {}) {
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
  const credentials: CredentialsSurface = {
    supported: true,
    status: vi.fn(async () => credential),
    set: vi.fn(async () => ({ source: "stored", username: "x-access-token" }) as const),
    delete: vi.fn(async () => ada),
    hostRepos: vi.fn(async () => hosts),
    createHostRepo: vi.fn(),
  };
  const sync = { state: (): SyncState => ({ ...INITIAL_SYNC_STATE, setup: "ask" }), whenReady: async () => {}, turnOn: vi.fn(async () => {}) };
  const core = createTestCore({
    modules: [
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
  return { remoteClone, credentials, running, sync, core };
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
    expect(text()).toContain("Using your git credentials (ada).");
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

  it("clones a big repository with its latest commit only, into a folder the user picks", async () => {
    const { remoteClone } = await render();
    await pick("ada/big");
    await click("Change…");
    expect(text()).toContain("Saves to /Volumes/Work/big");
    await click("Open");
    expect(remoteClone.start).toHaveBeenCalledWith(expect.objectContaining({ dest: "/Volumes/Work/big", shallow: true }));
  });

  it("reads a pasted address once typing stops, and asks for a token when it needs one", async () => {
    const { remoteClone, credentials } = await render({ hosts: [], credential: null });
    vi.mocked(remoteClone.branches).mockRejectedValueOnce(new Error("Sign in to read gitlab.com/team/wiki: paste a token with read access."));
    await type(urlInput(), "https://gitlab.com/team/wiki.git");
    expect(remoteClone.branches).not.toHaveBeenCalled();
    await settle(450);
    await settle();
    expect(text()).toContain("Sign in to read gitlab.com/team/wiki");
    expect(button("Open")).toHaveProperty("disabled", true);

    await type(document.querySelector<HTMLInputElement>('input[type="password"]')!, "glpat-x");
    await click("Save");
    expect(credentials.set).toHaveBeenCalledWith("https://gitlab.com/team/wiki.git", `${PARENT}/wiki`, "glpat-x");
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
