import { describe, expect, it, vi } from "vitest";
import { createTestCore } from "@/testing/test-core";
import type { CredentialsSurface, GitAccount } from "@/adapters/platform-adapter.interface";
import { gitAccountsModule, tokenHelp } from "./git-accounts";

const ada: GitAccount = { host: "github.com", source: "account", login: "ada", isDefault: true, rejected: false };
const work: GitAccount = { ...ada, login: "ada-work", isDefault: false };

async function setup() {
  const credentials = {
    supported: true,
    accounts: vi.fn(async () => [ada, work]),
    addAccount: vi.fn(async () => [ada, work]),
    removeAccount: vi.fn(async () => [ada]),
    setDefaultAccount: vi.fn(async () => [work, ada]),
    remoteAccount: vi.fn(async () => "ada-work"),
    setRemoteAccount: vi.fn(async () => {}),
    hostRepos: vi.fn(async () => []),
    createHostRepo: vi.fn(),
  } as unknown as CredentialsSurface;
  const core = createTestCore({ modules: [gitAccountsModule], platform: { credentials } });
  await core.boot();
  return { core, credentials };
}

describe("git accounts", () => {
  it("adds, orders and removes accounts through Rust, announcing each change", async () => {
    const { core, credentials } = await setup();
    const heard = vi.fn();
    core.hooks.on("git:credentials-changed", heard);
    await expect(core.gitAccounts.add("github.com", "ghp_x")).resolves.toEqual([ada, work]);
    expect(credentials.addAccount).toHaveBeenCalledWith("github.com", "ghp_x");
    await core.gitAccounts.makeDefault("github.com", "ada-work");
    expect(credentials.setDefaultAccount).toHaveBeenCalledWith("github.com", "ada-work");
    await core.gitAccounts.remove("github.com", "ada-work");
    expect(credentials.removeAccount).toHaveBeenCalledWith("github.com", "ada-work");
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("picks an account for one remote, announcing it for that remote's host", async () => {
    const { core, credentials } = await setup();
    const heard = vi.fn();
    core.hooks.on("git:credentials-changed", heard);
    const url = "https://gitlab.com/team/wiki.git";
    await expect(core.gitAccounts.chosenFor(url)).resolves.toBe("ada-work");
    await core.gitAccounts.chooseFor(url, null);
    expect(credentials.setRemoteAccount).toHaveBeenCalledWith(url, null);
    expect(heard).toHaveBeenCalledWith({ host: "gitlab.com" });
  });

  it("counts every credential change, whoever announced it", async () => {
    const { core } = await setup();
    const listener = vi.fn();
    core.gitAccounts.subscribe(listener);
    expect(core.gitAccounts.version()).toBe(0);
    core.hooks.emit("git:credentials-changed", { host: "gitlab.com" });
    expect(core.gitAccounts.version()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("announces nothing when the host refuses the token", async () => {
    const { core, credentials } = await setup();
    vi.mocked(credentials.addAccount).mockRejectedValueOnce(new Error("GitHub didn't accept that token."));
    await expect(core.gitAccounts.add("github.com", "bad")).rejects.toThrow("didn't accept");
    expect(core.gitAccounts.version()).toBe(0);
  });

  it("links to a token page with only the access needed", () => {
    expect(tokenHelp("github.com", "team")).toContain("target_name=team&contents=write");
    expect(tokenHelp("gitlab.com")).toContain("scopes=api,read_repository,write_repository");
    expect(tokenHelp("example.com")).toBeNull();
  });
});
