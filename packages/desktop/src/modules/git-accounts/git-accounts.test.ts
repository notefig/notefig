import { describe, expect, it, vi } from "vitest";
import { createTestCore } from "@/testing/test-core";
import type { CredentialsSurface, GitAccount } from "@/adapters/platform-adapter.interface";
import { gitAccountsModule, tokenHelp } from "./git-accounts";

const ada: GitAccount = { host: "github.com", source: "account", login: "ada", rejected: false };

async function setup() {
  const credentials = {
    supported: true,
    accounts: vi.fn(async () => [ada]),
    setAccount: vi.fn(async () => ada),
    deleteAccount: vi.fn(async () => ({ ...ada, source: "github-cli" }) as GitAccount),
    hostRepos: vi.fn(async () => []),
    createHostRepo: vi.fn(),
  } as unknown as CredentialsSurface;
  const core = createTestCore({ modules: [gitAccountsModule], platform: { credentials } });
  await core.boot();
  return { core, credentials };
}

describe("git accounts", () => {
  it("signs in and out through Rust, announcing each change", async () => {
    const { core, credentials } = await setup();
    const heard = vi.fn();
    core.hooks.on("git:credentials-changed", heard);
    await expect(core.gitAccounts.signIn("github.com", "ghp_x")).resolves.toEqual(ada);
    expect(credentials.setAccount).toHaveBeenCalledWith("github.com", "ghp_x");
    await core.gitAccounts.signOut("github.com");
    expect(credentials.deleteAccount).toHaveBeenCalledWith("github.com");
    expect(heard.mock.calls).toEqual([[{ host: "github.com" }], [{ host: "github.com" }]]);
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
    vi.mocked(credentials.setAccount).mockRejectedValueOnce(new Error("GitHub didn't accept that token."));
    await expect(core.gitAccounts.signIn("github.com", "bad")).rejects.toThrow("didn't accept");
    expect(core.gitAccounts.version()).toBe(0);
  });

  it("links to a token page with only the access needed", () => {
    expect(tokenHelp("github.com", "team")).toContain("target_name=team&contents=write");
    expect(tokenHelp("gitlab.com")).toContain("scopes=api,read_repository,write_repository");
    expect(tokenHelp("example.com")).toBeNull();
  });
});
