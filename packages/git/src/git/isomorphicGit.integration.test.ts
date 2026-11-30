import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
  chmod,
  lstat,
  readlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { Buffer } from "node:buffer";
import { dirname, join, resolve } from "node:path";
import git from "isomorphic-git";

import { createIsomorphicGitFs } from "./isomorphicGitFs";
import { IsomorphicGitService } from "./isomorphicGitService";
import type {
  GitHostDirEntry,
  GitHostLStatResult,
  GitHostStatResult,
  GitStorageHost,
} from "./types";

class MockPlatformStorageHost implements GitStorageHost {
  private locks = new Set<string>();

  constructor(private readonly rootDir: string) {}

  private resolvePath(path: string): string {
    return path.startsWith("/") ? path : resolve(this.rootDir, path);
  }

  async readFile(path: string): Promise<Uint8Array> {
    const buffer = await readFile(this.resolvePath(path));
    return new Uint8Array(buffer);
  }

  async readFileRange(path: string, start: number, end: number): Promise<Uint8Array> {
    const handle = await open(this.resolvePath(path), "r");
    try {
      const data = new Uint8Array(Math.max(0, end - start));
      const { bytesRead } = await handle.read(data, 0, data.length, start);
      return data.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  async writeFileAtomic(path: string, data: Uint8Array): Promise<void> {
    const absolutePath = this.resolvePath(path);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, Uint8Array.from(data));
  }

  async renameAtomic(from: string, to: string): Promise<void> {
    const fromPath = this.resolvePath(from);
    const toPath = this.resolvePath(to);
    await mkdir(dirname(toPath), { recursive: true });
    await rename(fromPath, toPath);
  }

  async deleteFile(path: string): Promise<void> {
    await rm(this.resolvePath(path));
  }

  async stat(path: string): Promise<GitHostStatResult> {
    try {
      const stats = await stat(this.resolvePath(path));
      return {
        exists: true,
        isFile: stats.isFile(),
        isDir: stats.isDirectory(),
        size: stats.size,
        mode: stats.mode,
        mtimeMs: stats.mtimeMs,
      };
    } catch {
      return { exists: false, isFile: false, isDir: false };
    }
  }

  async lstat(path: string): Promise<GitHostLStatResult> {
    try {
      const stats = await lstat(this.resolvePath(path));
      return {
        exists: true,
        isFile: stats.isFile(),
        isDir: stats.isDirectory(),
        isSymbolicLink: stats.isSymbolicLink(),
        size: stats.size,
        mode: stats.mode,
        mtimeMs: stats.mtimeMs,
      };
    } catch {
      return {
        exists: false,
        isFile: false,
        isDir: false,
        isSymbolicLink: false,
      };
    }
  }

  async readDir(path: string): Promise<GitHostDirEntry[]> {
    const entries = await readdir(this.resolvePath(path), {
      withFileTypes: true,
    });
    return entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDir: entry.isDirectory(),
      isSymbolicLink: entry.isSymbolicLink(),
    }));
  }

  async createDir(path: string): Promise<void> {
    await mkdir(this.resolvePath(path), { recursive: true });
  }

  async removeDir(path: string): Promise<void> {
    await rm(this.resolvePath(path), { recursive: true, force: false });
  }

  async readLink(path: string): Promise<string> {
    return readlink(this.resolvePath(path));
  }

  async createSymlink(target: string, path: string): Promise<void> {
    await symlink(target, this.resolvePath(path));
  }

  async chmod(path: string, mode: number): Promise<void> {
    await chmod(this.resolvePath(path), mode);
  }

  async lock(name: string): Promise<void> {
    if (this.locks.has(name)) {
      throw new Error(`Lock '${name}' already held`);
    }
    this.locks.add(name);
  }

  async unlock(name: string): Promise<void> {
    this.locks.delete(name);
  }
}

class MissingControlFilesStatHost extends MockPlatformStorageHost {
  override async stat(path: string): Promise<GitHostStatResult> {
    if (path.endsWith("/.git/HEAD") || path.endsWith("/.git/config")) {
      return { exists: false, isFile: false, isDir: false };
    }

    return super.stat(path);
  }
}

describe("createIsomorphicGitFs + IsomorphicGitService", () => {
  let repoDir: string;
  let host: MockPlatformStorageHost;
  const originalCompressionStream = globalThis.CompressionStream;
  const originalDecompressionStream = globalThis.DecompressionStream;

  beforeAll(() => {
    // isomorphic-git's CompressionStream path is unstable in this runtime.
    // Force the pako path for deterministic deflate/inflate behavior in tests.
    (
      globalThis as { CompressionStream?: typeof CompressionStream }
    ).CompressionStream = undefined;
    (
      globalThis as { DecompressionStream?: typeof DecompressionStream }
    ).DecompressionStream = undefined;
  });

  afterAll(() => {
    (
      globalThis as { CompressionStream?: typeof CompressionStream }
    ).CompressionStream = originalCompressionStream;
    (
      globalThis as { DecompressionStream?: typeof DecompressionStream }
    ).DecompressionStream = originalDecompressionStream;
  });

  beforeEach(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "metrists-git-it-"));
    host = new MockPlatformStorageHost(repoDir);
  });

  afterEach(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  it("maps host storage through isomorphic-git init", async () => {
    const service = new IsomorphicGitService(host, {
      repoPath: repoDir,
      gitDir: join(repoDir, ".git"),
    });
    await service.init({ defaultBranch: "main" });

    const headFile = await host.readFile(join(repoDir, ".git/HEAD"));
    const headText = Buffer.from(headFile).toString("utf8");
    expect(headText).toContain("refs/heads/main");

    const configFile = await host.readFile(join(repoDir, ".git/config"));
    const configText = Buffer.from(configFile).toString("utf8");
    expect(configText).toContain("[core]");
  });

  it("repairs incomplete .git metadata on init", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });

    await host.createDir(join(repoDir, ".git"));
    await host.createDir(join(repoDir, ".git/objects"));
    await host.createDir(join(repoDir, ".git/refs"));

    await service.init({ defaultBranch: "main" });

    const headFile = await host.readFile(join(repoDir, ".git/HEAD"));
    const headText = Buffer.from(headFile).toString("utf8");
    expect(headText).toContain("refs/heads/main");

    const configFile = await host.readFile(join(repoDir, ".git/config"));
    const configText = Buffer.from(configFile).toString("utf8");
    expect(configText).toContain("repositoryformatversion = 0");
  });

  it("writes control files on repeated init calls", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });

    await service.init({ defaultBranch: "main" });
    await service.init({ defaultBranch: "main" });

    const headFile = await host.readFile(join(repoDir, ".git/HEAD"));
    const configFile = await host.readFile(join(repoDir, ".git/config"));

    expect(Buffer.from(headFile).toString("utf8")).toContain("refs/heads/main");
    expect(Buffer.from(configFile).toString("utf8")).toContain("[core]");
  });

  it("returns success when kernel init fails but control files exist", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    const initSpy = jest
      .spyOn(git, "init")
      .mockRejectedValue(new Error("forced init failure"));

    try {
      await expect(
        service.init({ defaultBranch: "main" }),
      ).resolves.toBeUndefined();

      const headFile = await host.readFile(join(repoDir, ".git/HEAD"));
      const configFile = await host.readFile(join(repoDir, ".git/config"));

      expect(Buffer.from(headFile).toString("utf8")).toContain(
        "refs/heads/main",
      );
      expect(Buffer.from(configFile).toString("utf8")).toContain("[core]");
    } finally {
      initSpy.mockRestore();
    }
  });

  it("throws when kernel init fails and control files are missing", async () => {
    const missingStatHost = new MissingControlFilesStatHost(repoDir);
    const service = new IsomorphicGitService(missingStatHost, {
      repoPath: repoDir,
      gitDir: join(repoDir, ".git"),
    });
    const initSpy = jest
      .spyOn(git, "init")
      .mockRejectedValue(new Error("forced init failure"));

    try {
      await expect(
        service.init({ defaultBranch: "main" }),
      ).rejects.toMatchObject({
        name: "GitError",
        code: "CorruptRepository",
      });
    } finally {
      initSpy.mockRestore();
    }
  });

  it("reports untracked files before first commit", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("hello\n"),
    );

    const before = await service.status();
    expect(before.untracked).toEqual(["note.md"]);
  });

  it("limits status to a long list of paths and folders, walking only their folders", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    const encode = (text: string) => new TextEncoder().encode(text);
    await host.createDir(join(repoDir, "many"));
    await host.createDir(join(repoDir, "other"));
    await host.createDir(join(repoDir, "kept"));
    for (let i = 0; i < 100; i++) await host.writeFileAtomic(join(repoDir, "many", `${i}.md`), encode(`${i}\n`));
    await host.writeFileAtomic(join(repoDir, "other", "x.md"), encode("x\n"));
    await host.writeFileAtomic(join(repoDir, "kept", "k.md"), encode("k\n"));
    const asked = [...Array.from({ length: 80 }, (_, i) => `many/${i}.md`), "kept"];

    const { untracked } = await service.status({ filepaths: asked });
    expect(untracked).toHaveLength(81);
    expect(untracked).toContain("kept/k.md");
    expect(untracked).not.toContain("many/90.md");
    expect(untracked).not.toContain("other/x.md");
  });

  it("limits status to the given paths", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    const encode = (text: string) => new TextEncoder().encode(text);
    await host.writeFileAtomic(join(repoDir, "a.md"), encode("a\n"));
    await host.createDir(join(repoDir, "notes"));
    await host.writeFileAtomic(join(repoDir, "notes", "b.md"), encode("b\n"));
    await host.writeFileAtomic(join(repoDir, "c.md"), encode("c\n"));

    expect((await service.status({ filepaths: ["a.md", "notes"] })).untracked)
      .toEqual(["a.md", "notes/b.md"]);
    expect((await service.status()).untracked).toEqual([
      "a.md",
      "c.md",
      "notes/b.md",
    ]);
  });

  it("lists the files of a commit's tree", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    const encode = (text: string) => new TextEncoder().encode(text);
    await host.createDir(join(repoDir, "notes"));
    await host.writeFileAtomic(join(repoDir, "notes", "b.md"), encode("b\n"));
    await host.writeFileAtomic(join(repoDir, "a.md"), encode("a\n"));
    await service.addAllAndCommit({ message: "two", author: { name: "T", email: "t@x" } });

    await expect(service.listFiles()).resolves.toEqual(["a.md", "notes/b.md"]);
  });

  it("lists the files that differ between two commits, and reads their bytes", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    const encode = (text: string) => new TextEncoder().encode(text);
    const author = { name: "T", email: "t@x" };
    await host.createDir(join(repoDir, "notes"));
    await host.createDir(join(repoDir, "same"));
    await host.writeFileAtomic(join(repoDir, "notes", "b.md"), encode("b\n"));
    await host.writeFileAtomic(join(repoDir, "same", "c.md"), encode("c\n"));
    await host.writeFileAtomic(join(repoDir, "a.md"), encode("a\n"));
    const first = await service.addAllAndCommit({ message: "one", author });
    await host.writeFileAtomic(join(repoDir, "notes", "b.md"), encode("b2\n"));
    await host.deleteFile(join(repoDir, "a.md"));
    await host.writeFileAtomic(join(repoDir, "d.md"), encode("d\n"));
    const second = await service.addAllAndCommit({ message: "two", author });

    await expect(service.changedFiles(first!, second!)).resolves.toEqual(["a.md", "d.md", "notes/b.md"]);
    await expect(service.changedFiles(second!, second!)).resolves.toEqual([]);
    await expect(service.readFile({ ref: second!, filepath: "notes/b.md" })).resolves.toEqual(encode("b2\n"));
    await expect(service.readFile({ ref: second!, filepath: "a.md" })).resolves.toBeNull();
    await expect(service.mergeBase(second!, first!)).resolves.toBe(first);
    await expect(service.mergeBase("refs/heads/main", first!)).resolves.toBe(first);
  });

  it("lists a new mode and a file swapped with a folder; unstaging follows the ref, not the worktree", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    const encode = (text: string) => new TextEncoder().encode(text);
    const author = { name: "T", email: "t@x" };
    await host.writeFileAtomic(join(repoDir, "run.sh"), encode("echo\n"));
    await host.writeFileAtomic(join(repoDir, "doc"), encode("a file\n"));
    const first = (await service.addAllAndCommit({ message: "one", author }))!;
    await host.writeFileAtomic(join(repoDir, "run.sh"), encode("echo hi\n"));
    await host.chmod(join(repoDir, "run.sh"), 0o755);
    const second = (await service.addAllAndCommit({ message: "two", author }))!;
    await expect(service.changedFiles(first, second)).resolves.toEqual(["run.sh"]);

    // A file API writes the bytes and can't set the bit: the index keeps
    // the ref's mode, so the next commit doesn't take it back.
    await host.chmod(join(repoDir, "run.sh"), 0o644);
    await service.unstage({ filepath: "run.sh", ref: second });
    const kept = await service.commit({ message: "same", author });
    await expect(service.changedFiles(second, kept)).resolves.toEqual([]);

    await host.deleteFile(join(repoDir, "doc"));
    await host.createDir(join(repoDir, "doc"));
    await host.writeFileAtomic(join(repoDir, "doc", "inside.md"), encode("now a folder\n"));
    const third = (await service.addAllAndCommit({ message: "three", author }))!;
    await expect(service.changedFiles(second, third)).resolves.toEqual(["doc", "doc/inside.md"]);
    await expect(service.readFile({ ref: third, filepath: "doc" })).resolves.toBeNull();
    await expect(service.readFile({ ref: second, filepath: "doc/inside.md" })).resolves.toBeNull();

    // A folder at the ref is never staged as a file.
    await service.unstage({ filepath: "doc", ref: third });
    const same = await service.commit({ message: "same", author });
    await expect(service.changedFiles(third, same)).resolves.toEqual([]);
  });

  it("reads the repo's config and checked-out branch", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    await host.writeFileAtomic(
      join(repoDir, ".git", "config"),
      new TextEncoder().encode('[remote "origin"]\n\turl = https://h/o/r.git\n[user]\n\tname = Ada\n'),
    );

    await expect(service.getConfig("remote.origin.url")).resolves.toBe("https://h/o/r.git");
    await expect(service.getConfig("user.name")).resolves.toBe("Ada");
    await expect(service.getConfig("user.email")).resolves.toBeUndefined();
    await expect(service.currentBranch()).resolves.toBe("main");
    await host.writeFileAtomic(join(repoDir, ".gitignore"), new TextEncoder().encode(".claude/\n"));
    await expect(service.isIgnored(".claude/settings.json")).resolves.toBe(true);
    await expect(service.isIgnored("notes.md")).resolves.toBe(false);
  });

  it("stages a stored blob without touching the worktree, keeping the file's mode", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    const encode = (text: string) => new TextEncoder().encode(text);
    const author = { name: "T", email: "t@x" };
    await host.writeFileAtomic(join(repoDir, "run.md"), encode("one\n"));
    await host.chmod(join(repoDir, "run.md"), 0o755);
    await host.writeFileAtomic(join(repoDir, "sub", "note.md"), encode("one\n"));
    const first = (await service.addAllAndCommit({ message: "one", author }))!;

    for (const filepath of ["run.md", "sub/note.md", "sub/new.md"]) {
      const oid = await service.writeBlob(encode(`staged ${filepath}\n`));
      await service.stageBlob({ filepath, oid, modeFrom: first });
    }
    const second = await service.commit({ message: "two", author });

    expect(new TextDecoder().decode((await service.readFile({ ref: second, filepath: "sub/new.md" }))!)).toBe("staged sub/new.md\n");
    expect(new TextDecoder().decode((await service.readFile({ ref: second, filepath: "run.md" }))!)).toBe("staged run.md\n");
    await expect(service.changedFiles(first, second)).resolves.toEqual(["run.md", "sub/new.md", "sub/note.md"]);
    // The worktree still has what was there.
    expect(new TextDecoder().decode(await host.readFile(join(repoDir, "run.md")))).toBe("one\n");
  });

  it("builds a tree with files written into it, touching neither index nor worktree", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    const encode = (text: string) => new TextEncoder().encode(text);
    const decode = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes!);
    const author = { name: "T", email: "t@x" };
    await host.writeFileAtomic(join(repoDir, "run.md"), encode("one\n"));
    await host.chmod(join(repoDir, "run.md"), 0o755);
    await host.writeFileAtomic(join(repoDir, "sub", "note.md"), encode("one\n"));
    await host.writeFileAtomic(join(repoDir, "keep.md"), encode("kept\n"));
    const first = (await service.addAllAndCommit({ message: "one", author }))!;
    const [{ commit }] = await service.log({ ref: first, depth: 1 });

    const tree = await service.treeWith({
      tree: commit.tree,
      files: ["run.md", "sub/note.md", "new/deep/a.md"].map((filepath) => ({ filepath, bytes: encode(`wip ${filepath}\n`) })),
    });
    const wip = await service.commit({ message: "wip", author, tree, parent: [first], noUpdateBranch: true });

    for (const filepath of ["run.md", "sub/note.md", "new/deep/a.md"]) {
      expect(decode(await service.readFile({ ref: wip, filepath }))).toBe(`wip ${filepath}\n`);
    }
    expect(decode(await service.readFile({ ref: wip, filepath: "keep.md" }))).toBe("kept\n");
    await expect(service.changedFiles(first, wip)).resolves.toEqual(["new/deep/a.md", "run.md", "sub/note.md"]);
    // Same files, same tree: a heartbeat with nothing new changes nothing.
    await expect(service.treeWith({ tree: commit.tree, files: [] })).resolves.toBe(commit.tree);
    // The branch, the index and the worktree are where they were.
    expect((await service.log({ depth: 1 }))[0]?.oid).toBe(first);
    await expect(service.status()).resolves.toMatchObject({ staged: [], unstaged: [], untracked: [] });
    expect(decode(await host.readFile(join(repoDir, "run.md")))).toBe("one\n");
  });

  it("writes, lists and deletes local refs under a prefix", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    await host.writeFileAtomic(join(repoDir, "a.md"), new TextEncoder().encode("a\n"));
    const oid = (await service.addAllAndCommit({ message: "one", author: { name: "T", email: "t@x" } }))!;
    const blob = await service.writeBlob(new TextEncoder().encode("kept\n"));

    expect(new TextDecoder().decode((await service.readFile({ ref: blob, filepath: "" }))!)).toBe("kept\n");
    await expect(service.listRefs("refs/keep/")).resolves.toEqual([]);
    await service.writeRef("refs/keep/2", oid);
    await service.writeRef("refs/keep/1", blob);
    await expect(service.listRefs("refs/keep/")).resolves.toEqual(["refs/keep/1", "refs/keep/2"]);
    await service.deleteRef("refs/keep/1");
    await expect(service.listRefs("refs/keep")).resolves.toEqual(["refs/keep/2"]);
    expect((await service.log({ ref: "refs/keep/2", depth: 1 }))[0]?.oid).toBe(oid);
  });

  describe("remoteTarget", () => {
    const withConfig = async (config: string) => {
      const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
      await service.init({ defaultBranch: "main" });
      await host.writeFileAtomic(join(repoDir, ".git", "config"), new TextEncoder().encode(config));
      return service;
    };
    const REF = "refs/heads/main";

    it("falls back to origin", async () => {
      const service = await withConfig('[remote "origin"]\n\turl = https://h/o.git\n');
      await expect(service.remoteTarget("push")).resolves.toEqual({ remote: "origin", url: "https://h/o.git", branch: "main", remoteRef: REF, upstreamRenamed: false });
    });

    it("pushes to the push remote and push URL, and pulls from the upstream", async () => {
      const service = await withConfig(
        '[branch "main"]\n\tremote = up\n\tpushRemote = fork\n[remote "up"]\n\turl = https://h/up.git\n[remote "fork"]\n\turl = https://h/f.git\n\tpushurl = https://h/fp.git\n',
      );
      await expect(service.remoteTarget("push")).resolves.toMatchObject({ remote: "fork", url: "https://h/fp.git" });
      await expect(service.remoteTarget("pull")).resolves.toMatchObject({ remote: "up", url: "https://h/up.git" });
    });

    it("honours remote.pushDefault", async () => {
      const service = await withConfig('[remote]\n\tpushDefault = fork\n[remote "origin"]\n\turl = https://h/o.git\n[remote "fork"]\n\turl = https://h/f.git\n');
      await expect(service.remoteTarget("push")).resolves.toMatchObject({ url: "https://h/f.git" });
      await expect(service.remoteTarget("pull")).resolves.toMatchObject({ url: "https://h/o.git" });
    });

    it("pulls a differently named upstream and marks it for push", async () => {
      const service = await withConfig('[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/trunk\n[remote "origin"]\n\turl = https://h/o.git\n');
      await expect(service.remoteTarget("pull")).resolves.toMatchObject({ remoteRef: "refs/heads/trunk" });
      await expect(service.remoteTarget("push")).resolves.toMatchObject({ remoteRef: REF, upstreamRenamed: true });
    });

    it("says when there's no remote", async () => {
      const service = await withConfig("");
      await expect(service.remoteTarget("push")).resolves.toEqual({ problem: expect.stringMatching(/no remote/), kind: "no-remote" });
    });
  });

  it("returns empty log for initialized repo without commits", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await expect(service.log()).resolves.toEqual([]);
  });

  it("returns status for initialized repo without commits", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    const status = await service.status();

    expect(status.repoPath).toBe(repoDir);
    expect(status.currentBranch).toBe("main");
    expect(status.staged).toEqual([]);
    expect(status.unstaged).toEqual([]);
    expect(status.untracked).toEqual([]);
    expect(status.conflicts).toEqual([]);
  });

  it("throws RepoNotFound for status when repository is not initialized", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });

    await expect(service.status()).rejects.toMatchObject({
      name: "GitError",
      code: "RepoNotFound",
    });
  });

  it("stages and commits via mock storage host", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("hello\n"),
    );

    await service.add({ filepath: ["note.md"] });
    const commit = await service.commit({
      message: "Add note",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });
    expect(commit).toHaveLength(40);
  });

  it("lists branches and supports branch creation", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    await host.writeFileAtomic(
      join(repoDir, "a.md"),
      new TextEncoder().encode("a\n"),
    );
    await service.add({ filepath: ["a.md"] });
    await service.commit({
      message: "init",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await service.createBranch({ ref: "feature/test" });

    const branches = await service.listBranches();
    expect(branches).toEqual(expect.arrayContaining(["main", "feature/test"]));
  });

  it("supports switch branch and log per ref", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    await host.writeFileAtomic(
      join(repoDir, "base.md"),
      new TextEncoder().encode("base\n"),
    );
    await service.add({ filepath: ["base.md"] });
    const baseCommit = await service.commit({
      message: "base",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await service.createBranch({ ref: "feature/test" });
    await service.switchBranch({ ref: "feature/test" });

    await host.writeFileAtomic(
      join(repoDir, "feature.md"),
      new TextEncoder().encode("feature\n"),
    );
    await service.add({ filepath: ["feature.md"] });
    const featureCommit = await service.commit({
      message: "feature",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    const featureStatus = await service.status();
    expect(featureStatus.currentBranch).toBe("feature/test");

    await service.switchBranch({ ref: "main" });
    const mainStatus = await service.status();
    expect(mainStatus.currentBranch).toBe("main");

    const mainLog = await service.log({ ref: "main" });
    const featureLog = await service.log({
      ref: "feature/test",
    });

    expect(mainLog[0]?.oid).toBe(baseCommit);
    expect(featureLog[0]?.oid).toBe(featureCommit);
    expect(featureLog[1]?.oid).toBe(baseCommit);
  });

  it("reports status transitions and restores file with checkoutPaths", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });
    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("hello\n"),
    );

    const untracked = await service.status();
    expect(untracked.untracked).toEqual(["note.md"]);

    await service.add({ filepath: ["note.md"] });
    const staged = await service.status();
    expect(staged.staged).toEqual([{ path: "note.md", type: "added" }]);

    await service.commit({
      message: "Add note",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    const clean = await service.status();
    expect(clean.staged).toEqual([]);
    expect(clean.unstaged).toEqual([]);
    expect(clean.untracked).toEqual([]);

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("changed\n"),
    );
    const dirty = await service.status();
    expect(dirty.unstaged).toEqual([{ path: "note.md", type: "modified" }]);

    await service.checkoutPaths({
      filepaths: ["note.md"],
    });

    const restoredText = await readFile(join(repoDir, "note.md"), "utf8");
    expect(restoredText).toBe("hello\n");

    const restored = await service.status();
    expect(restored.unstaged).toEqual([]);
  });

  it("reports staged modifications and unstaged deletion accurately", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "2026-05-05.md"),
      new TextEncoder().encode("day 1\n"),
    );
    await host.writeFileAtomic(
      join(repoDir, "2026-05-06.md"),
      new TextEncoder().encode("day 2\n"),
    );
    await host.writeFileAtomic(
      join(repoDir, "h.md"),
      new TextEncoder().encode("hello\n"),
    );

    await service.add({
      filepath: ["2026-05-05.md", "2026-05-06.md", "h.md"],
    });
    await service.commit({
      message: "baseline",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "2026-05-05.md"),
      new TextEncoder().encode("day 1 updated\n"),
    );
    await host.writeFileAtomic(
      join(repoDir, "2026-05-06.md"),
      new TextEncoder().encode("day 2 updated\n"),
    );
    await host.deleteFile(join(repoDir, "h.md"));

    await service.add({
      filepath: ["2026-05-05.md", "2026-05-06.md"],
    });

    const status = await service.status();

    expect(status.staged).toEqual(
      expect.arrayContaining([
        { path: "2026-05-05.md", type: "modified" },
        { path: "2026-05-06.md", type: "modified" },
      ]),
    );
    expect(status.unstaged).toEqual(
      expect.arrayContaining([{ path: "h.md", type: "deleted" }]),
    );
  });

  it("removes deleted files from index before commit", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("hello\n"),
    );
    await service.add({ filepath: ["note.md"] });
    await service.commit({
      message: "baseline",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.deleteFile(join(repoDir, "note.md"));
    const before = await service.status();
    expect(before.unstaged).toEqual(
      expect.arrayContaining([{ path: "note.md", type: "deleted" }]),
    );

    await service.remove({ filepath: "note.md" });
    const after = await service.status();
    expect(after.unstaged).toEqual([]);
    expect(after.staged).toEqual(
      expect.arrayContaining([{ path: "note.md", type: "deleted" }]),
    );
  });

  it("addAllAndCommit stages mixed changes and commits once", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "keep.md"),
      new TextEncoder().encode("keep\n"),
    );
    await host.writeFileAtomic(
      join(repoDir, "delete.md"),
      new TextEncoder().encode("delete\n"),
    );
    await service.add({
      filepath: ["keep.md", "delete.md"],
    });
    await service.commit({
      message: "baseline",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "keep.md"),
      new TextEncoder().encode("keep updated\n"),
    );
    await host.deleteFile(join(repoDir, "delete.md"));
    await host.writeFileAtomic(
      join(repoDir, "new.md"),
      new TextEncoder().encode("new\n"),
    );

    const oid = await service.addAllAndCommit({
      message: "checkpoint",
      author: { name: "Metrists", email: "dev@metrists.app" },
    });

    expect(oid).toBeTruthy();

    const status = await service.status();
    expect(status.staged).toEqual([]);
    expect(status.unstaged).toEqual([]);
    expect(status.untracked).toEqual([]);
  });

  it("addAllAndCommit stages mixed changes including deletions", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "keep.md"),
      new TextEncoder().encode("keep\n"),
    );
    await host.writeFileAtomic(
      join(repoDir, "delete-me.md"),
      new TextEncoder().encode("delete me\n"),
    );
    await service.add({
      filepath: ["keep.md", "delete-me.md"],
    });
    await service.commit({
      message: "baseline",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "keep.md"),
      new TextEncoder().encode("keep updated\n"),
    );
    await host.deleteFile(join(repoDir, "delete-me.md"));
    await host.writeFileAtomic(
      join(repoDir, "new.md"),
      new TextEncoder().encode("new file\n"),
    );

    const oid = await service.addAllAndCommit({
      message: "checkpoint",
      author: { name: "Metrists", email: "dev@metrists.app" },
    });

    expect(oid).toBeTruthy();

    const status = await service.status();
    expect(status.staged).toEqual([]);
    expect(status.unstaged).toEqual([]);
    expect(status.untracked).toEqual([]);
  });

  it("addAllAndCommit returns null when there are no changes", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    const oid = await service.addAllAndCommit({
      message: "noop",
      author: { name: "Metrists", email: "dev@metrists.app" },
    });

    expect(oid).toBeNull();
  });

  it("addAllAndCommit stages mixed changes and creates commit", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "a.md"),
      new TextEncoder().encode("a\n"),
    );
    await host.writeFileAtomic(
      join(repoDir, "b.md"),
      new TextEncoder().encode("b\n"),
    );
    await service.add({ filepath: ["a.md", "b.md"] });
    await service.commit({
      message: "baseline",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "a.md"),
      new TextEncoder().encode("a updated\n"),
    );
    await host.writeFileAtomic(
      join(repoDir, "c.md"),
      new TextEncoder().encode("c\n"),
    );
    await host.deleteFile(join(repoDir, "b.md"));

    const oid = await service.addAllAndCommit({
      message: "mixed changes",
      author: { name: "Metrists", email: "dev@metrists.app" },
    });

    expect(oid).toHaveLength(40);

    const clean = await service.status();
    expect(clean.staged).toEqual([]);
    expect(clean.unstaged).toEqual([]);
    expect(clean.untracked).toEqual([]);
  });

  it("revertCommit creates a new commit restoring parent content", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("one\n"),
    );
    await service.add({ filepath: ["note.md"] });
    const baseCommit = await service.commit({
      message: "base",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("two\n"),
    );
    await service.add({ filepath: ["note.md"] });
    const changeCommit = await service.commit({
      message: "change",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    const revertCommit = await service.revertCommit({
      oid: changeCommit,
      author: { name: "Metrists", email: "dev@metrists.app" },
    });

    expect(revertCommit).toHaveLength(40);

    const restoredText = await readFile(join(repoDir, "note.md"), "utf8");
    expect(restoredText).toBe("one\n");

    const log = await service.log();
    expect(log[0]?.oid).toBe(revertCommit);
    expect(log[1]?.oid).toBe(changeCommit);
    expect(log[2]?.oid).toBe(baseCommit);
  });

  it("revertCommit detects conflicts when HEAD has diverged", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("one\n"),
    );
    await service.add({ filepath: ["note.md"] });
    await service.commit({
      message: "base",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("two\n"),
    );
    await service.add({ filepath: ["note.md"] });
    const changeCommit = await service.commit({
      message: "change",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("three\n"),
    );
    await service.add({ filepath: ["note.md"] });
    await service.commit({
      message: "change again",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await expect(
      service.revertCommit({
        oid: changeCommit,
        author: { name: "Metrists", email: "dev@metrists.app" },
      }),
    ).rejects.toMatchObject({
      name: "GitError",
      code: "MergeRequired",
    });

    const currentText = await readFile(join(repoDir, "note.md"), "utf8");
    expect(currentText).toBe("three\n");
  });

  it("revertCommit is a no-op when HEAD is already reverted", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("one\n"),
    );
    await service.add({ filepath: ["note.md"] });
    await service.commit({
      message: "base",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("two\n"),
    );
    await service.add({ filepath: ["note.md"] });
    const changeCommit = await service.commit({
      message: "change",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    // Revert the change once
    await service.revertCommit({
      oid: changeCommit,
      author: { name: "Metrists", email: "dev@metrists.app" },
    });

    const currentText = await readFile(join(repoDir, "note.md"), "utf8");
    expect(currentText).toBe("one\n");

    // Revert the same commit again — HEAD already matches parent
    const secondRevert = await service.revertCommit({
      oid: changeCommit,
      author: { name: "Metrists", email: "dev@metrists.app" },
    });

    expect(secondRevert).toBeNull();

    const log = await service.log();
    expect(log).toHaveLength(3);
  });

  it("abortRevert restores working tree to HEAD", async () => {
    const service = new IsomorphicGitService(host, { repoPath: repoDir, gitDir: join(repoDir, ".git") });
    await service.init({ defaultBranch: "main" });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("one\n"),
    );
    await service.add({ filepath: ["note.md"] });
    await service.commit({
      message: "base",
      author: { name: "Metrists", email: "dev@metrists.app" },
      committer: { name: "Metrists", email: "dev@metrists.app" },
    });

    await host.writeFileAtomic(
      join(repoDir, "note.md"),
      new TextEncoder().encode("dirty\n"),
    );

    await service.abortRevert();

    const currentText = await readFile(join(repoDir, "note.md"), "utf8");
    expect(currentText).toBe("one\n");

    const status = await service.status();
    expect(status.staged).toEqual([]);
    expect(status.unstaged).toEqual([]);
  });

  it("validates strict stat payloads in fs shim", async () => {
    const invalidHost: GitStorageHost = {
      readFile: async () => new Uint8Array(),
      readFileRange: async () => new Uint8Array(),
      writeFileAtomic: async () => undefined,
      renameAtomic: async () => undefined,
      deleteFile: async () => undefined,
      stat: async () =>
        ({
          exists: true,
          isFile: true,
          isDir: false,
        }) as unknown as GitHostStatResult,
      lstat: async () => ({
        exists: false,
        isFile: false,
        isDir: false,
        isSymbolicLink: false,
      }),
      readDir: async () => [],
      createDir: async () => undefined,
      removeDir: async () => undefined,
      readLink: async () => "",
      createSymlink: async () => undefined,
      chmod: async () => undefined,
      lock: async () => undefined,
      unlock: async () => undefined,
    };

    const fsClient = createIsomorphicGitFs(invalidHost) as unknown as {
      promises: { stat(path: string): Promise<unknown> };
    };
    await expect(fsClient.promises.stat("/repo/file")).rejects.toMatchObject({
      code: "EIO",
    });
  });
});

describe("IsomorphicGitService with a detached gitDir (gitdir separate from worktree)", () => {
  let workspaceDir: string;
  let gitDir: string;
  let host: MockPlatformStorageHost;
  let service: IsomorphicGitService;
  const originalCompressionStream = globalThis.CompressionStream;
  const originalDecompressionStream = globalThis.DecompressionStream;

  beforeAll(() => {
    (
      globalThis as { CompressionStream?: typeof CompressionStream }
    ).CompressionStream = undefined;
    (
      globalThis as { DecompressionStream?: typeof DecompressionStream }
    ).DecompressionStream = undefined;
  });

  afterAll(() => {
    (
      globalThis as { CompressionStream?: typeof CompressionStream }
    ).CompressionStream = originalCompressionStream;
    (
      globalThis as { DecompressionStream?: typeof DecompressionStream }
    ).DecompressionStream = originalDecompressionStream;
  });

  beforeEach(async () => {
    workspaceDir = await mkdtemp(join(tmpdir(), "detached-gitdir-it-"));
    gitDir = join(workspaceDir, ".meta", ".git");
    host = new MockPlatformStorageHost(workspaceDir);
    service = new IsomorphicGitService(host, {
      repoPath: workspaceDir,
      gitDir,
    });
  });

  afterEach(async () => {
    await rm(workspaceDir, { recursive: true, force: true });
  });

  it("never writes into <repoPath>/.git when gitDir is set", async () => {
    await service.init({ defaultBranch: "main" });

    const defaultGitDir = await host.stat(join(workspaceDir, ".git"));
    expect(defaultGitDir.exists).toBe(false);

    const historyHead = await host.readFile(join(gitDir, "HEAD"));
    expect(Buffer.from(historyHead).toString("utf8")).toContain(
      "refs/heads/main",
    );
  });

  it("round-trips checkpoint -> log -> diff (readTextFile) -> restore on a single file", async () => {
    await service.init({ defaultBranch: "main" });

    await writeFile(join(workspaceDir, "notes.md"), "# Notes\n\nfirst draft\n");
    const oid1 = await service.addAllAndCommit({
      message: "checkpoint: first draft",
      author: { name: "claude-code", email: "agent@metrists.local" },
    });
    expect(oid1).toBeTruthy();

    await writeFile(
      join(workspaceDir, "notes.md"),
      "# Notes\n\nfirst draft\n\nsecond paragraph\n",
    );
    const oid2 = await service.addAllAndCommit({
      message: "checkpoint: add second paragraph",
      author: { name: "claude-code", email: "agent@metrists.local" },
    });
    expect(oid2).toBeTruthy();

    const commits = await service.log({
      filepath: "notes.md",
    });
    expect(commits.map((c) => c.commit.message.trim())).toEqual([
      "checkpoint: add second paragraph",
      "checkpoint: first draft",
    ]);

    const contentAtOid1 = await service.readTextFile({
      ref: oid1 as string,
      filepath: "notes.md",
    });
    const contentAtOid2 = await service.readTextFile({
      ref: oid2 as string,
      filepath: "notes.md",
    });
    expect(contentAtOid1).toBe("# Notes\n\nfirst draft\n");
    expect(contentAtOid2).toBe("# Notes\n\nfirst draft\n\nsecond paragraph\n");

    // "Restore" checkpoint 1: write its content back over the live file.
    await writeFile(join(workspaceDir, "notes.md"), contentAtOid1);
    const restored = await readFile(join(workspaceDir, "notes.md"), "utf8");
    expect(restored).toBe(contentAtOid1);
  });

  it("two repos over one worktree stay independent when the primary excludes the secondary's dir", async () => {
    // The worktree's OWN repo, gitdir at the conventional <dir>/.git —
    // its own service instance, exactly as two repos require two bindings.
    const primaryService = new IsomorphicGitService(host, {
      repoPath: workspaceDir,
      gitDir: join(workspaceDir, ".git"),
    });
    await primaryService.init({ defaultBranch: "main" });
    await writeFile(join(workspaceDir, "README.md"), "# project readme\n");
    await primaryService.addAllAndCommit({
      message: "init project repo",
      author: { name: "user", email: "user@example.com" },
    });

    // Hide the secondary repo's directory from the primary via the
    // gitdir-local exclude (standard git: `.git/info/exclude`, never the
    // tracked .gitignore). init already created a stock file — append.
    const primaryExclude = join(workspaceDir, ".git", "info", "exclude");
    const stock = await readFile(primaryExclude, "utf8");
    await writeFile(primaryExclude, `${stock}.meta/\n`);

    // The SECONDARY detached-gitdir repo, same worktree.
    await service.init({ defaultBranch: "main" });
    await writeFile(join(workspaceDir, "notes.md"), "draft\n");
    await service.addAllAndCommit({
      message: "checkpoint",
      author: { name: "second", email: "second@example.com" },
    });

    const ownStatus = await primaryService.status();
    // notes.md was never added to the primary repo, README.md is committed,
    // and the exclude hides everything under .meta/ — so the primary's
    // status must contain exactly one untracked path. A tolerant
    // "everything else is .meta/" assertion would pass vacuously; the
    // exact match is what proves the isolation.
    expect(ownStatus.untracked).toEqual(["notes.md"]);
  });
});
