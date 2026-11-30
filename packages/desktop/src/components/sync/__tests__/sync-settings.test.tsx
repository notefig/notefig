import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defineModule } from "@notefig/core";
import { CoreProvider } from "@notefig/core/react";
import "@/utils/intl";
import { createTestCore } from "@/testing/test-core";
import type { CredentialStatus, CredentialsSurface, GitAccount } from "@/adapters/platform-adapter.interface";
import { SettingsSection } from "@/components/editor/settings-section";
import { gitAccountsModule } from "@/modules/git-accounts";
import { createWorkspaceGitRemote } from "@/modules/git-remote";
import { INITIAL_SYNC_STATE, type SyncState, type WorkspaceSync } from "@/modules/sync";
import { ProjectSync } from "../sync-settings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const remote = { url: "https://github.com/team/notes.git", branch: "main" };
const ada: CredentialStatus = { source: "account", username: "ada" };
const signedIn: GitAccount = { host: "github.com", source: "account", login: "ada", isDefault: true, rejected: false };
const work: GitAccount = { ...signedIn, login: "ada-work", isDefault: false };

const workspacePath = "/work/notes";

function fakeSync(): WorkspaceSync {
  return {
    workspacePath,
    turnOn: vi.fn(async () => {}),
    previewPublish: vi.fn(async () => ({ files: 3, excluded: [".claude"], branch: "main", commits: 0 })),
    publish: vi.fn(async () => {}),
    decline: vi.fn(async () => {}),
    turnOffForEveryone: vi.fn(async () => {}),
    resume: vi.fn(),
    takeRemote: vi.fn(),
    dismissOverwritten: vi.fn(),
    syncNow: vi.fn(async () => {}),
  } as unknown as WorkspaceSync;
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function render(state: Partial<SyncState>, credential: CredentialStatus | null = ada, accounts: GitAccount[] = [signedIn]) {
  let current = credential;
  let chosen: string | null = null;
  const credentials: CredentialsSurface = {
    supported: true,
    status: vi.fn(async () => current),
    set: vi.fn(async () => (current = { source: "stored", username: "x-access-token" })),
    delete: vi.fn(async () => (current = ada)),
    accounts: vi.fn(async () => accounts),
    refreshAccounts: vi.fn(async () => accounts),
    addAccount: vi.fn(),
    removeAccount: vi.fn(),
    setDefaultAccount: vi.fn(),
    remoteAccount: vi.fn(async () => chosen),
    setRemoteAccount: vi.fn(async (_url: string, login: string | null) => {
      chosen = login;
      current = { source: "account", username: login ?? "ada" };
    }),
    hostRepos: vi.fn(async () => []),
    createHostRepo: vi.fn(async (host: string, login: string, name: string) => ({
      host,
      fullName: `${login}/${name}`,
      url: `https://${host}/${login}/${name}.git`,
      private: true,
      defaultBranch: null,
      sizeKb: null,
      account: login,
    })),
  };
  const core = createTestCore({
    modules: [
      gitAccountsModule,
      defineModule({
        name: "gitRemote",
        needs: [gitAccountsModule],
        workspace: {
          create: (ctx) =>
            createWorkspaceGitRemote({
              workspacePath: ctx.workspace.path,
              gitWorker: { create: vi.fn(), dispose: vi.fn() },
              credentials,
              announce: (host) => ctx.hooks.emit("git:credentials-changed", { host }),
            }),
        },
      }),
    ],
    platform: { credentials },
  });
  await core.boot();
  await core.workspace(workspacePath).open();
  const sync = fakeSync();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient();
  const show = (next: Partial<SyncState>) =>
    act(async () =>
      root!.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(CoreProvider, {
            core,
            children: createElement(SettingsSection, {
              id: "sync",
              title: "Sync",
              children: createElement(ProjectSync, { sync, state: { ...INITIAL_SYNC_STATE, remote, ...next } }),
            }),
          }),
        ),
      ),
    );
  await show(state);
  // The section's header slot mounts, then the credential query resolves.
  await settle();
  await settle();
  return { sync, credentials, core, text: () => host.textContent ?? "", show };
}

const button = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('button, [role="switch"]')].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label)!;
const click = (label: string) => act(async () => button(label).click());
/** The way on from a stop. */
const stopActions = () => [...document.querySelectorAll("[data-sync-stop] button")].map((b) => b.textContent?.trim());
/** The section header's controls, by label. */
const header = () => ["Sync now"].filter((label) => button(label));
/** Open a Radix select from the keyboard (jsdom has no pointer capture). */
const openSelect = (trigger: HTMLElement) =>
  act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
const pickOption = async (label: string) => {
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === label)!;
  await act(async () => {
    option.focus();
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
  await settle();
};
const deviceSwitch = () => document.querySelector<HTMLElement>('[role="switch"]');
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("a project's Sync settings", () => {
  it("offers to turn on a project, naming the remote and the account it signs in with, and shows what to fix", async () => {
    const { sync, text } = await render({ setup: "off" });
    expect(document.querySelector("[data-sync-remote]")?.textContent).toContain("github.com/team/notesmain");
    expect(text()).toContain("Everyone who opens the project is asked");
    expect(text()).toContain("Signing in as ada.");

    vi.mocked(sync.turnOn).mockRejectedValueOnce(new Error("These credentials can't push."));
    await click("Turn on sync");
    expect(sync.turnOn).toHaveBeenCalled();
    expect(text()).toContain("These credentials can't push.");
  });

  it("asks this device with a switch, and the switch stops it here again", async () => {
    const asked = await render({ setup: "ask" });
    expect(asked.text()).toContain("Sync it on this device?");
    expect(deviceSwitch()?.getAttribute("aria-checked")).toBe("false");
    await click("Sync on this device");
    expect(asked.sync.turnOn).toHaveBeenCalled();
    act(() => root?.unmount());

    const on = await render({ setup: "on" });
    expect(deviceSwitch()?.getAttribute("aria-checked")).toBe("true");
    await click("Sync on this device");
    expect(on.sync.decline).toHaveBeenCalled();
  });

  it("signs the remote in as another of the user's accounts, read again in place, and back to the default", async () => {
    const { credentials, text } = await render({ setup: "on" }, ada, [signedIn, work]);
    const trigger = () => document.querySelector<HTMLElement>('[aria-label="Account"]')!;
    expect(trigger().textContent).toBe("Default (ada)");
    await openSelect(trigger());
    expect(options()).toEqual(["Default (ada)", "ada-work", "Add account…"]);
    await pickOption("ada-work");
    expect(credentials.setRemoteAccount).toHaveBeenCalledWith(remote.url, "ada-work");
    expect(trigger().textContent).toBe("ada-work");
    expect(text()).toContain("Signing in as ada-work.");

    await openSelect(trigger());
    await pickOption("Default (ada)");
    expect(credentials.setRemoteAccount).toHaveBeenLastCalledWith(remote.url, null);
  });

  it("names the default as the default, even when it was picked by name", async () => {
    const { core } = await render({ setup: "on" }, ada, [signedIn, work]);
    await act(async () => core.gitAccounts.chooseFor(remote.url, "ada"));
    await settle();
    expect(document.querySelector<HTMLElement>('[aria-label="Account"]')!.textContent).toBe("Default (ada)");
  });

  it("drops a token saved for the repository from before accounts", async () => {
    const { credentials, text } = await render({ setup: "on" }, { source: "stored", username: "x-access-token" });
    expect(text()).toContain("Using a token saved for this repository.");
    expect(document.querySelector('[aria-label="Account"]')).toBeNull();
    await click("Use my accounts instead");
    await settle();
    expect(credentials.delete).toHaveBeenCalledWith(remote.url, workspacePath);
    expect(text()).toContain("Signing in as ada.");
  });

  it("takes a token for a remote on a host accounts don't cover", async () => {
    const self = { url: "https://git.example.com/team/notes.git", branch: "main" };
    const { credentials } = await render({ setup: "on", remote: self }, { source: "git", username: "ada" });
    expect(document.querySelector('[aria-label="Account"]')).toBeNull();
    await click("Use a token for this repository");
    await type(document.querySelector('input[type="password"]')!, "tok");
    await click("Save");
    expect(credentials.set).toHaveBeenCalledWith(self.url, workspacePath, "tok");
  });

  it("signs in over SSH with the ssh-agent, with no token to paste", async () => {
    const { credentials, text } = await render({ setup: "on", remote: { url: "git@github.com:team/notes.git", branch: "main" } });
    expect(text()).toContain("Using SSH (your ssh-agent).");
    expect(credentials.status).not.toHaveBeenCalled();
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it("sends a remote nothing signs in to to Git accounts, without asking for a token", async () => {
    const { text, core } = await render({ setup: "off" }, null, []);
    expect(text()).toContain("Not signed in to GitHub. Add an account under Git accounts.");
    expect(document.querySelector('input[type="password"]')).toBeNull();
    await click("Git accounts");
    expect(new URLSearchParams(core.url.search()).get("settings")).toBe("git-accounts");
  });

  it("shows why sync stopped, and the way on", async () => {
    const rewritten = await render({ setup: "on", fault: "diverged", detail: "It was force-pushed." });
    expect(rewritten.text()).toContain("It was force-pushed.");
    expect(stopActions()).toEqual(["Use the remote's version"]);
    await click("Use the remote's version");
    expect(rewritten.sync.takeRemote).toHaveBeenCalled();
    act(() => root?.unmount());

    const paused = await render({
      setup: "on",
      fault: "paused",
      summary: { since: null, localFiles: ["a.md"], remoteFiles: ["b.md", "c.md"], people: ["Bo"] },
    });
    expect(paused.text()).toContain("You have 1 local changes since you started; the remote has 2 from Bo.");
    await click("Go on");
    expect(paused.sync.resume).toHaveBeenCalled();
  });

  it.each([
    ["off", { setup: "off" }, [], []],
    ["ask", { setup: "ask" }, [], []],
    ["declined", { setup: "declined" }, [], []],
    ["idle", { setup: "on" }, [], ["Sync now"]],
    ["pushing", { setup: "on", activity: "pushing" }, [], ["Sync now"]],
    ["offline", { setup: "on", fault: "offline", detail: "Can't reach it." }, [], ["Sync now"]],
    ["throttled", { setup: "on", fault: "throttled", detail: "Slow down." }, [], ["Sync now"]],
    ["auth-error", { setup: "on", fault: "auth-error", detail: "Rejected." }, ["Try again"], []],
    ["diverged", { setup: "on", fault: "diverged", detail: "a.md" }, ["Use the remote's version"], []],
    [
      "paused",
      { setup: "on", fault: "paused", summary: { since: null, localFiles: [], remoteFiles: [], people: [] } },
      ["Go on"],
      [],
    ],
  ] as const)("lays out %s the same way: the remote's rows, then what a stop needs", async (status, state, ways, controls) => {
    await render(state as Partial<SyncState>);
    expect(document.querySelector("[data-sync-settings]")?.getAttribute("data-sync-settings")).toBe(status);
    expect(document.querySelector("[data-sync-remote]")?.textContent).toContain("github.com/team/notes");
    expect(stopActions()).toEqual(ways);
    expect(header()).toEqual(controls);
  });

  it("lists the text a merge replaced, newest first, with where it's kept, until dismissed", async () => {
    const { sync, text } = await render({
      setup: "on",
      overwritten: [
        { path: "a.md", text: "Mine, first.", recovery: "refs/notefig/recovery/1-abc:a.md" },
        { path: "img.png", text: null, recovery: "refs/notefig/recovery/2-def:img.png" },
      ],
    });
    expect(text()).toContain("Newer edits replaced 2 pieces of your text");
    const items = [...document.querySelectorAll("[data-sync-overwritten] li")].map((item) => item.textContent);
    expect(items).toEqual([
      "img.pngYour version of this file was replaced.Kept on this device: git show refs/notefig/recovery/2-def:img.png",
      "a.mdMine, first.Kept on this device: git show refs/notefig/recovery/1-abc:a.md",
    ]);
    expect(stopActions()).toEqual([]);
    await click("Dismiss");
    expect(sync.dismissOverwritten).toHaveBeenCalled();
  });

  it("names who else syncs the branch now, and where they are, and nobody when solo", async () => {
    const { text, show } = await render({
      setup: "on",
      peers: [
        { deviceId: "b", name: "Bob", colour: "#000", cursor: { path: "docs/plan.md", unit: 0 }, claims: [], wip: null },
        { deviceId: "c", name: null, colour: "#fff", cursor: null, claims: [], wip: null },
      ],
    });
    expect(text()).toContain("Also syncing now: Bob (plan.md), Someone");
    await show({ setup: "on" });
    expect(text()).not.toContain("Bob");
  });

  it("offers nothing to press where sync can't run, only why", async () => {
    const { text } = await render({ setup: "unavailable", remote: null, reason: "No remote to sync with." });
    expect(text()).toContain("No remote to sync with.");
    expect(document.querySelectorAll("button")).toHaveLength(0);
  });

  it("tries again after a sign-in failure, over SSH too, by resuming", async () => {
    const { sync, text } = await render({
      setup: "on",
      fault: "auth-error",
      detail: "Host key verification failed.",
      remote: { url: "git@github.com:team/notes.git", branch: "main" },
    });
    expect(text()).toContain("Host key verification failed.");
    await click("Try again");
    expect(sync.resume).toHaveBeenCalled();
    expect(sync.syncNow).not.toHaveBeenCalled();
  });

  it("syncs now from the header while running", async () => {
    const { sync } = await render({ setup: "on" });
    await click("Sync now");
    expect(sync.syncNow).toHaveBeenCalled();
    expect(sync.resume).not.toHaveBeenCalled();
  });

  it("turns off for everyone only after a confirming dialog", async () => {
    const { sync } = await render({ setup: "on" });
    await click("Turn off…");
    expect(sync.turnOffForEveryone).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Turn off sync for everyone?");
    await click("Turn off for everyone");
    expect(sync.turnOffForEveryone).toHaveBeenCalled();
  });
});

describe("Sync settings for a folder with no remote", () => {
  it("creates a repository on an account it's signed in to, shows what goes, then publishes", async () => {
    const { sync, credentials, text } = await render({ setup: "unpublished", remote: null }, ada, [signedIn]);
    expect(text()).toContain("This folder has no remote yet.");
    expect((document.querySelector('[aria-label="Repository name"]') as HTMLInputElement).value).toBe("notes");

    await click("Create on GitHub");
    expect(credentials.createHostRepo).toHaveBeenCalledWith("github.com", "ada", "notes");
    // The default account pushes it: nothing to pick for the remote.
    expect(credentials.setRemoteAccount).not.toHaveBeenCalled();
    expect(sync.previewPublish).toHaveBeenCalledWith("https://github.com/ada/notes.git");
    expect(text()).toContain("3 files go to github.com/ada/notes, on main.");
    expect(text()).toContain("Left out: .claude.");
    expect(text()).not.toContain("earlier commit");
    expect(sync.publish).not.toHaveBeenCalled();

    await click("Publish");
    expect(sync.publish).toHaveBeenCalledWith("https://github.com/ada/notes.git");
  });

  it("says a repository's earlier commits go with it", async () => {
    const { sync, text } = await render({ setup: "unpublished", remote: null }, ada, [signedIn]);
    vi.mocked(sync.previewPublish).mockResolvedValueOnce({ files: 3, excluded: [], branch: "main", commits: 12 });
    await click("Create on GitHub");
    expect(text()).toContain("Its 12 earlier commits go too, with every file they held, even ones deleted or left out since.");
  });

  it("creates it under another account, and pushes to it as that account", async () => {
    const { credentials } = await render({ setup: "unpublished", remote: null }, ada, [signedIn, work]);
    await openSelect(document.querySelector<HTMLElement>('[aria-label="Account"]')!);
    await pickOption("GitHub · ada-work");
    await click("Create");
    expect(credentials.createHostRepo).toHaveBeenCalledWith("github.com", "ada-work", "notes");
    expect(credentials.setRemoteAccount).toHaveBeenCalledWith("https://github.com/ada-work/notes.git", "ada-work");
  });

  it("takes an empty repository's address, says how it signs in, and what's wrong with it", async () => {
    const { sync, text } = await render({ setup: "unpublished", remote: null }, ada, []);
    expect(button("Create on GitHub")).toBeUndefined();
    await type(document.querySelector('[aria-label="Repository"]')!, "https://gitlab.com/team/wiki.git");
    await settle();
    expect(text()).toContain("Signing in as ada.");

    vi.mocked(sync.previewPublish).mockRejectedValueOnce(new Error("gitlab.com/team/wiki isn't empty."));
    await click("Next");
    expect(text()).toContain("isn't empty");
    await click("Next");
    expect(text()).toContain("3 files go to gitlab.com/team/wiki");
    await click("Cancel");
    expect(text()).toContain("This folder has no remote yet.");
  });
});
