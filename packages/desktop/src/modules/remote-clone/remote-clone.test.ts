/**
 * Cloning into a new folder over a real remote (`git http-backend`), with
 * `@notefig/git` run in-process where the app runs it in the git worker.
 */
import { promises as fsp } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestRemote, inProcessGit, nodeFs, runGit, type TestRemote } from "@/testing/test-sync";
import { CloneCancelled, SignInNeeded, createRemoteClone, repoNameOf } from "./remote-clone";

vi.setConfig({ testTimeout: 30_000 });

let remote: TestRemote | null = null;

afterEach(() => {
  remote?.cleanup();
  remote = null;
});

async function setup() {
  remote = await createTestRemote({ "note.md": "# Note\n", "folder/deep.md": "Deep.\n" });
  const fs = nodeFs();
  const gitWorker = inProcessGit(fs, remote.http);
  const clone = createRemoteClone({ supported: () => true, gitWorker, fs, ui: { documentsDir: async () => "/Users/ada/Documents" }, pollMs: 1 });
  return { remote, clone, dest: join(remote.root, "Notefig", "remote") };
}

const exists = (path: string) => fsp.access(path).then(() => true, () => false);

describe("remote clone", () => {
  it("names the folder after the repository, under Documents/Notefig", async () => {
    const { clone } = await setup();
    expect(await clone.defaultParent()).toBe("/Users/ada/Documents/Notefig");
    expect(repoNameOf("https://github.com/team/notes.git")).toBe("notes");
    expect(repoNameOf("git@gitlab.com:team/sub/handbook.git")).toBe("handbook");
    expect(repoNameOf("https://example.com/")).toBe("project");
  });

  it("lists the branches, and says when signing in would help", async () => {
    const { clone, remote, dest } = await setup();
    expect(await clone.branches(remote.url, dest)).toEqual({ head: "main", branches: ["main"] });
    remote.mode = "unauthorized";
    const refused = clone.branches(remote.url, dest);
    await expect(refused).rejects.toBeInstanceOf(SignInNeeded);
    await expect(refused).rejects.toThrow(/Sign in to 127.0.0.1/);
    await expect(clone.branches("ftp://nope", dest)).rejects.toThrow(/HTTPS or SSH/);
    expect(await exists(dest)).toBe(false);
  });

  it("clones the branch into a new folder, reporting progress, as git would have", async () => {
    const { clone, remote, dest } = await setup();
    const job = clone.start({ url: remote.url, branch: "main", dest });
    const phases = new Set<string>();
    job.subscribe(() => phases.add(job.progress()!.phase));
    await job.done;

    expect(await fsp.readFile(join(dest, "folder", "deep.md"), "utf8")).toBe("Deep.\n");
    expect(await runGit(dest, ["status", "--porcelain"])).toBe("");
    expect(await runGit(dest, ["rev-parse", "HEAD"])).toBe(await remote.tip());
    expect(await runGit(dest, ["config", "remote.origin.url"])).toBe(remote.url);
    expect(phases.size).toBeGreaterThan(0);
  });

  it("clones a symlink as a file holding its target, as git does without symlinks", async () => {
    const { clone, remote, dest } = await setup();
    const seed = join(remote.root, "seed");
    await fsp.symlink("note.md", join(seed, "link.md"));
    await runGit(seed, ["add", "link.md"]);
    await runGit(seed, ["commit", "-q", "-m", "link"]);
    await runGit(seed, ["push", "-q", remote.bare, "main"]);

    await clone.start({ url: remote.url, branch: "main", dest }).done;
    expect(await fsp.readFile(join(dest, "link.md"), "utf8")).toBe("note.md");
    expect(await fsp.readFile(join(dest, "note.md"), "utf8")).toBe("# Note\n");
  });

  it("clones only the latest commit when shallow", async () => {
    const { clone, remote, dest } = await setup();
    const plain = await remote.clone("plain");
    await remote.pushFromPlainGit(plain, { "note.md": "# Two\n" }, "two");
    await clone.start({ url: remote.url, branch: "main", dest, shallow: true }).done;
    expect(await runGit(dest, ["rev-list", "--count", "HEAD"])).toBe("1");
  });

  it("never clones over a folder that exists", async () => {
    const { clone, remote, dest } = await setup();
    await fsp.mkdir(dest, { recursive: true });
    await fsp.writeFile(join(dest, "mine.md"), "Mine.\n");
    expect(await clone.checkDest(dest)).toMatch(/already exists/);
    await expect(clone.start({ url: remote.url, branch: "main", dest }).done).rejects.toThrow(/already exists/);
    expect(await fsp.readFile(join(dest, "mine.md"), "utf8")).toBe("Mine.\n");
  });

  it("leaves alone a folder made after the check", async () => {
    const { remote, dest } = await setup();
    const fs = nodeFs();
    // Another app makes the folder between the check and the clone's own.
    const racing = { ...fs, exists: async (paths: string[]) => {
      const found = await fs.exists(paths);
      await fsp.mkdir(dest, { recursive: true });
      await fsp.writeFile(join(dest, "theirs.md"), "Theirs.\n");
      return found;
    } };
    const clone = createRemoteClone({ supported: () => true, gitWorker: inProcessGit(fs, remote.http), fs: racing, ui: { documentsDir: async () => null }, pollMs: 1 });
    await expect(clone.start({ url: remote.url, branch: "main", dest }).done).rejects.toThrow(/already exists/);
    expect(await fsp.readFile(join(dest, "theirs.md"), "utf8")).toBe("Theirs.\n");
  });

  it("leaves nothing behind when cancelled or refused", async () => {
    const { clone, remote, dest } = await setup();
    const job = clone.start({ url: remote.url, branch: "main", dest });
    job.cancel();
    await expect(job.done).rejects.toBeInstanceOf(CloneCancelled);
    expect(await exists(dest)).toBe(false);

    remote.mode = "unauthorized";
    await expect(clone.start({ url: remote.url, branch: "main", dest }).done).rejects.toBeInstanceOf(SignInNeeded);
    expect(await exists(dest)).toBe(false);
    expect(await exists(join(remote.root, "Notefig"))).toBe(true);
  });
});
