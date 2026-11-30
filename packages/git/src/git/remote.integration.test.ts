/**
 * The remote operations against system `git http-backend` (as a CGI behind
 * a tiny Node server that demands Basic auth), through the same
 * `GitHttpClient` port and credential reference desktop uses.
 */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import isoGit from "isomorphic-git";

import { sshBridgeUrl, withBasicAuth } from "./httpClient";
import { isSshRemote } from "./remoteUrl";
import { IsomorphicGitService } from "./isomorphicGitService";
import {
  GIT_AUTHOR,
  NodeGitStorageHost,
  SYSTEM_GIT_IDENTITY,
  hasSystemGit,
  runGit,
} from "./realGit.test-helpers";
import type { GitHttpClient, GitRemote, GitServiceDeps } from "./types";
import { createGitWorkerApi, createRpcGitService } from "./workerBoundary";

const describeIfGit = hasSystemGit ? describe : describe.skip;

const nodeHttp: GitHttpClient = {
  async request({ url, method, headers, body }) {
    const res = await fetch(url, { method, headers, body });
    return {
      status: res.status,
      headers: Object.fromEntries(res.headers),
      body: new Uint8Array(await res.arrayBuffer()),
    };
  },
};
const http = withBasicAuth(nodeHttp, {
  tester: { username: "tester", password: "secret" },
});
const AUTH = `Basic ${Buffer.from("tester:secret").toString("base64")}`;

/** Serve `root`'s bare repos via `git http-backend`; 401 without AUTH. */
async function listen(
  handle: (
    req: import("node:http").IncomingMessage,
    body: Buffer,
  ) => Promise<[number, Record<string, string>, Buffer]>,
): Promise<{ url: string; server: Server }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const [status, headers, body] = await handle(req, Buffer.concat(chunks));
    res.writeHead(status, headers).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    server,
  };
}

function httpBackend(root: string) {
  return listen(async (req, body) => {
    if (req.headers.authorization !== AUTH) return [401, {}, Buffer.alloc(0)];
    const url = new URL(req.url ?? "/", "http://localhost");
    const child = spawn("git", ["http-backend"], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        HOME: root,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method ?? "GET",
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        REMOTE_USER: "tester",
      },
    });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stdin.end(body);
    await new Promise((resolve) => child.on("close", resolve));
    // CGI reply: headers (with an optional `Status:`), a blank line, body.
    const reply = Buffer.concat(out);
    const split = reply.indexOf("\r\n\r\n");
    const head = reply.subarray(0, split).toString();
    const headers = Object.fromEntries(
      head.split("\r\n").map((line) => line.split(/:\s*/, 2)),
    );
    const status = Number(headers.Status?.slice(0, 3) ?? 200);
    return [status, headers, reply.subarray(split + 4)];
  });
}

describe("SSH remotes", () => {
  it.each([
    "git@github.com:team/notes.git",
    "gh:team/notes.git",
    "g:team/notes.git",
    "host:notes[2026].git",
    "git@host:/abs/notes.git",
    "git@[::1]:notes.git",
    "ssh://git@host:2222/team/notes.git",
  ])("recognises %s", (url) => expect(isSshRemote(url)).toBe(true));

  it.each([
    "https://github.com/team/notes.git",
    "http://host/notes.git",
    "file:///srv/notes.git",
    "/srv/notes.git",
    "./notes.git",
    "C:\\repos\\notes.git",
    "C:/repos/notes.git",
    "ext::sh -c evil",
  ])("doesn't take %s for one", (url) => expect(isSshRemote(url)).toBe(false));

  it("reaches the port through the bridge URL isomorphic-git accepts", async () => {
    const urls: string[] = [];
    const port: GitHttpClient = {
      async request({ url }) {
        urls.push(url);
        return { status: 401, headers: {}, body: new Uint8Array() };
      },
    };
    const service = new IsomorphicGitService(new NodeGitStorageHost("/r"), { repoPath: "/r", gitDir: "/r/.git" }, { http: port });
    const url = "git@github.com:team/notes.git";
    await expect(service.listRemoteRefs({ url })).rejects.toMatchObject({ code: "AuthRequired" });
    expect(urls).toEqual([`${sshBridgeUrl(url)}/info/refs?service=git-upload-pack`]);
    expect(urls[0]).toContain("ssh.notefig.invalid/git%40github.com%3Ateam%2Fnotes.git/");
  });
});

describeIfGit("remote operations over git http-backend", () => {
  let root: string;
  let bare: string;
  let seed: string;
  let server: Server;
  let remote: GitRemote;
  let seedOid: string;

  const git = (cwd: string, ...args: string[]) => runGit(cwd, args);
  const bareRef = async (ref: string) =>
    (await git(bare, "for-each-ref", "--format=%(objectname)", ref)) || null;

  /** Commit `text` as note.md in the seed worktree and push it to main. */
  async function seedCommit(text: string): Promise<string> {
    writeFileSync(join(seed, "note.md"), text);
    await git(seed, ...SYSTEM_GIT_IDENTITY, "commit", "-qam", text);
    await git(seed, "push", "-qf", bare, "main");
    return git(seed, "rev-parse", "HEAD");
  }

  const serviceAt = (dir: string, deps: GitServiceDeps = { http }) =>
    new IsomorphicGitService(
      new NodeGitStorageHost(dir),
      { repoPath: dir, gitDir: join(dir, ".git") },
      deps,
    );

  async function clone(name: string, deps?: GitServiceDeps) {
    const dir = join(root, name);
    await git(root, "clone", "-q", bare, dir);
    return { dir, service: serviceAt(dir, deps) };
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "git-remote-"));
    bare = join(root, "remote.git");
    seed = join(root, "seed");
    await git(root, "init", "-q", "--bare", "-b", "main", bare);
    await git(root, "init", "-q", "-b", "main", seed);
    writeFileSync(join(seed, "note.md"), "one\n");
    await git(seed, "add", ".");
    await git(seed, ...SYSTEM_GIT_IDENTITY, "commit", "-qm", "seed");
    await git(seed, "push", "-q", bare, "main");
    seedOid = await git(seed, "rev-parse", "HEAD");
    const backend = await httpBackend(root);
    server = backend.server;
    remote = { url: `${backend.url}/remote.git`, credential: "tester" };
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });

  it("lists the remote's refs under the given prefixes", async () => {
    await git(bare, "update-ref", "refs/notefig/presence/a", seedOid);
    await git(bare, "update-ref", "refs/other/x", seedOid);
    const { service } = await clone("a");

    expect(await service.listRemoteRefs(remote, ["refs/notefig/"])).toEqual([
      { ref: "refs/notefig/presence/a", oid: seedOid },
    ]);
    const all = (await service.listRemoteRefs(remote)).map((r) => r.ref);
    expect(all).toEqual(
      expect.arrayContaining(["HEAD", "refs/heads/main", "refs/other/x"]),
    );
  });

  it("fetches a commit ref, a blob ref and a parentless commit ref", async () => {
    const { dir, service } = await clone("a");
    const next = await seedCommit("two\n");
    writeFileSync(join(root, "payload"), "payload\n");
    const blob = await git(bare, "hash-object", "-w", join(root, "payload"));
    await git(bare, "update-ref", "refs/notefig/blob", blob);
    const orphan = await git(
      bare,
      ...SYSTEM_GIT_IDENTITY,
      "commit-tree",
      `${next}^{tree}`,
      "-m",
      "orphan",
    );
    await git(bare, "update-ref", "refs/notefig/orphan", orphan);

    const refs = [
      "refs/heads/main",
      "refs/notefig/blob",
      "refs/notefig/orphan",
      "refs/notefig/none",
    ];
    expect(await service.fetchRefs(remote, refs)).toEqual([
      { ref: "refs/heads/main", oid: next },
      { ref: "refs/notefig/blob", oid: blob },
      { ref: "refs/notefig/orphan", oid: orphan },
      { ref: "refs/notefig/none", oid: null },
    ]);
    expect(await service.readTextFile({ ref: next, filepath: "note.md" })).toBe(
      "two\n",
    );
    expect(await git(dir, "cat-file", "-p", blob)).toBe("payload");
    expect(await git(dir, "cat-file", "-t", orphan)).toBe("commit");
    expect(await git(dir, "rev-parse", "refs/remotes/origin/main")).toBe(next);
  });

  it("drops a transient fetch's packs, and the branch keeps what it shared", async () => {
    const { dir, service } = await clone("transient");
    const packs = async () => Number(/packs: (\d+)/.exec(await git(dir, "count-objects", "-v"))![1]);
    const before = await packs();
    // A presence commit on a branch tip this clone hasn't fetched yet.
    const tip = await seedCommit("two\n");
    await git(seed, ...SYSTEM_GIT_IDENTITY, "commit", "--allow-empty", "-qm", "here");
    await git(seed, "push", "-q", bare, "HEAD:refs/notefig/p");
    // Side by side, as a pull can run while sync reads presence.
    await Promise.all([
      service.fetchRefs(remote, ["refs/notefig/p"], { transient: true }),
      service.fetchRefs(remote, ["refs/heads/main"]),
    ]);
    expect(await packs()).toBe(before + 2);

    // A later session drops it too.
    await serviceAt(dir).sweepTransient({ olderThanMs: 0 });
    expect(await packs()).toBe(before + 1);
    expect(await service.readTextFile({ ref: tip, filepath: "note.md" })).toBe("two\n");
    await git(dir, "fsck", "--connectivity-only", "--no-dangling");
  });

  it("creates a ref only if absent, at push time and on the remote", async () => {
    const { service } = await clone("a");
    const create = { ref: "refs/notefig/lease", oid: seedOid, expect: null };

    await service.pushRef(remote, create);
    expect(await bareRef("refs/notefig/lease")).toBe(seedOid);
    await expect(service.pushRef(remote, create)).rejects.toMatchObject({
      code: "RefConflict",
    });

    // The ref appears between the push's advertisement and its POST.
    const racing: GitHttpClient = {
      async request(request) {
        const response = await http.request(request);
        if (request.url.endsWith("service=git-receive-pack")) {
          await git(bare, "update-ref", "refs/notefig/race", seedOid);
        }
        return response;
      },
    };
    const { service: raced } = await clone("b", { http: racing });
    await expect(
      raced.pushRef(remote, {
        ref: "refs/notefig/race",
        oid: seedOid,
        expect: null,
      }),
    ).rejects.toMatchObject({ code: "PushRejected" });
  });

  it("refuses a non-fast-forward push unless forced, and deletes", async () => {
    const { dir, service } = await clone("a");
    const sideways = await git(
      dir,
      ...SYSTEM_GIT_IDENTITY,
      "commit-tree",
      `${seedOid}^{tree}`,
      "-p",
      seedOid,
      "-m",
      "side",
    );
    const main = { ref: "refs/heads/main", oid: sideways };
    await service.pushRef(remote, main); // fast-forward from seedOid
    expect(await bareRef("refs/heads/main")).toBe(sideways);
    const ahead = await seedCommit("two\n"); // not a descendant of sideways

    await expect(service.pushRef(remote, main)).rejects.toMatchObject({
      code: "NotFastForward",
    });
    expect(await bareRef("refs/heads/main")).toBe(ahead);

    await service.pushRef(remote, { ...main, force: true });
    expect(await bareRef("refs/heads/main")).toBe(sideways);

    await git(bare, "update-ref", "refs/notefig/wip/a", seedOid);
    await service.pushRef(remote, { ref: "refs/notefig/wip/a", delete: true });
    expect(await bareRef("refs/notefig/wip/a")).toBeNull();
  });

  it("merges with the injected driver, and stops on a conflict without one", async () => {
    const { dir, service } = await clone("a");
    const commit = async (text: string) => {
      writeFileSync(join(dir, "note.md"), text);
      await git(dir, ...SYSTEM_GIT_IDENTITY, "commit", "-qam", text);
    };
    await git(dir, "checkout", "-qb", "theirs");
    await commit("theirs\n");
    await git(dir, "checkout", "-q", "main");
    await commit("ours\n");
    const input = { theirs: "theirs", author: GIT_AUTHOR };

    await expect(service.merge(input)).rejects.toMatchObject({
      code: "MergeRequired",
    });

    const driven = serviceAt(dir, {
      mergeDriver: ({ contents: [, ours, theirs] }) => ({
        cleanMerge: true,
        mergedText: ours + theirs,
      }),
    });
    const result = await driven.merge(input);
    expect(result.mergeCommit).toBe(true);
    expect(
      await driven.readTextFile({ ref: result.oid!, filepath: "note.md" }),
    ).toBe("ours\ntheirs\n");
  });

  it("maps HTTP statuses and no response to GitError codes", async () => {
    const { service } = await clone("a");
    await expect(
      service.listRemoteRefs({ url: remote.url }),
    ).rejects.toMatchObject({ code: "AuthRequired" });
    await expect(
      service.listRemoteRefs({
        ...remote,
        url: remote.url.replace("remote.git", "missing.git"),
      }),
    ).rejects.toMatchObject({ code: "RepoNotFound" });

    let status = 0;
    const fake = await listen(async () => [status, {}, Buffer.from("nope")]);
    try {
      for (const [code, expected] of [
        [403, "AuthFailed"],
        [429, "Throttled"],
        [500, "RemoteError"],
      ] as const) {
        status = code;
        await expect(
          service.listRemoteRefs({ url: fake.url }),
        ).rejects.toMatchObject({ code: expected });
      }
    } finally {
      fake.server.closeAllConnections();
      await new Promise((resolve) => fake.server.close(resolve));
    }
    await expect(
      service.listRemoteRefs({ url: fake.url }),
    ).rejects.toMatchObject({ code: "Network" });
  });

  describe("pullBranch", () => {
    const target = { remote: "origin", url: "", branch: "main", remoteRef: "refs/heads/main", upstreamRenamed: false };
    const write = (dir: string, file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    /** Commit a change to the seed and push it. */
    async function remoteChange(change: (dir: string) => void) {
      change(seed);
      await git(seed, "add", "-A");
      await git(seed, ...SYSTEM_GIT_IDENTITY, "commit", "-qm", "remote");
      await git(seed, "push", "-q", bare, "main");
      return git(seed, "rev-parse", "HEAD");
    }
    const pull = (service: IsomorphicGitService) => service.pullBranch(remote, { ...target, url: remote.url });
    const editNote = (dir: string) => write(dir, "note.md", "remote\n");
    const addNew = (dir: string) => write(dir, "new.md", "remote\n");

    it("updates the files and the branch, and keeps unrelated local edits", async () => {
      const { dir, service } = await clone("a");
      write(dir, "other.md", "local\n");
      const tip = await remoteChange((d) => {
        editNote(d);
        addNew(d);
      });
      await expect(pull(service)).resolves.toBe(2);
      expect(await git(dir, "rev-parse", "HEAD")).toBe(tip);
      expect(readFileSync(join(dir, "note.md"), "utf8")).toBe("remote\n");
      expect(readFileSync(join(dir, "new.md"), "utf8")).toBe("remote\n");
      expect(await git(dir, "status", "--porcelain")).toBe("?? other.md");
      await expect(pull(service)).resolves.toBe(0);
    });

    it("deletes what the remote deleted", async () => {
      const { dir, service } = await clone("a");
      await remoteChange((d) => rmSync(join(d, "note.md")));
      await expect(pull(service)).resolves.toBe(1);
      expect(existsSync(join(dir, "note.md"))).toBe(false);
      expect(await git(dir, "status", "--porcelain")).toBe("");
    });

    const stage = (text: string) => async (dir: string) => {
      write(dir, "note.md", text);
      await git(dir, "add", "note.md");
    };
    it.each<[string, (d: string) => void, (d: string) => void | Promise<void>, RegExp]>([
      ["an unstaged edit", editNote, (d) => write(d, "note.md", "local\n"), /Local changes in note.md/],
      ["a staged edit", editNote, stage("staged\n"), /Local changes in note.md/],
      [
        "a staged edit with the file put back",
        editNote,
        async (d) => {
          await stage("staged\n")(d);
          write(d, "note.md", "one\n");
        },
        /Local changes in note.md/,
      ],
      ["an untracked file in the way", addNew, (d) => write(d, "new.md", "local\n"), /Local changes in new.md/],
      [
        "an ignored file in the way",
        addNew,
        (d) => {
          writeFileSync(join(d, ".git/info/exclude"), "new.md\n");
          write(d, "new.md", "local\n");
        },
        /Local changes in new.md/,
      ],
      ["a mode change", (d) => chmodSync(join(d, "note.md"), 0o755), () => {}, /permissions changed for note.md/],
      [
        "a new executable",
        (d) => {
          write(d, "run.sh", "echo\n");
          chmodSync(join(d, "run.sh"), 0o755);
        },
        () => {},
        /permissions changed for run.sh/,
      ],
      [
        "a file becoming a folder",
        (d) => {
          rmSync(join(d, "note.md"));
          write(d, "note.md/inner.md", "x\n");
        },
        () => {},
        /between a file and a folder/,
      ],
    ])("refuses %s without moving anything", async (_name, change, prepare, message) => {
      const { dir, service } = await clone("a");
      await remoteChange(change);
      const head = await git(dir, "rev-parse", "HEAD");
      await prepare(dir);
      const before = await git(dir, "status", "--porcelain", "--ignored");
      const staged = await git(dir, "ls-files", "-s");

      await expect(pull(service)).rejects.toMatchObject({ code: "PullRefused", message: expect.stringMatching(message) });
      expect(await git(dir, "rev-parse", "HEAD")).toBe(head);
      expect(await git(dir, "status", "--porcelain", "--ignored")).toBe(before);
      expect(await git(dir, "ls-files", "-s")).toBe(staged);
    });

    it("refuses when both sides moved, and has nothing to do when ahead", async () => {
      const { dir, service } = await clone("a");
      write(dir, "mine.md", "mine\n");
      await git(dir, "add", "-A");
      await git(dir, ...SYSTEM_GIT_IDENTITY, "commit", "-qm", "local");
      await expect(pull(service)).resolves.toBe(0);
      await remoteChange(editNote);
      await expect(pull(service)).rejects.toMatchObject({ code: "PullRefused", message: expect.stringMatching(/both moved/) });
    });

    it("pushes forward only, and says when there is nothing to push", async () => {
      const { dir, service } = await clone("a");
      const push = () => service.pushBranch(remote, { ...target, url: remote.url });
      await expect(push()).resolves.toBe(false);
      write(dir, "mine.md", "mine\n");
      await git(dir, "add", "-A");
      await git(dir, ...SYSTEM_GIT_IDENTITY, "commit", "-qm", "local");
      await expect(push()).resolves.toBe(true);
      expect(await bareRef("refs/heads/main")).toBe(await git(dir, "rev-parse", "HEAD"));

      await remoteChange(editNote).catch(() => {});
      await expect(service.pushBranch(remote, { ...target, url: remote.url, upstreamRenamed: true })).rejects.toThrow(/another name/);
    });

    it("uses a non-origin remote's refspec and tracking namespace", async () => {
      const { dir, service } = await clone("a");
      await git(dir, "remote", "rename", "origin", "up");
      const tip = await remoteChange(editNote);
      const pullTarget = await service.remoteTarget("pull");
      if ("problem" in pullTarget) throw new Error(pullTarget.problem);
      expect(pullTarget.remote).toBe("up");
      await service.pullBranch({ ...remote, name: pullTarget.remote }, { ...pullTarget, url: remote.url });
      expect(await git(dir, "rev-parse", "refs/remotes/up/main")).toBe(tip);
      await expect(git(dir, "rev-parse", "refs/remotes/origin/main")).rejects.toThrow();

      await git(dir, "remote", "add", "fork", bare);
      await git(dir, "config", "branch.main.pushRemote", "fork");
      write(dir, "mine.md", "mine\n");
      await git(dir, "add", "-A");
      await git(dir, ...SYSTEM_GIT_IDENTITY, "commit", "-qm", "local");
      const pushTarget = await service.remoteTarget("push");
      if ("problem" in pushTarget) throw new Error(pushTarget.problem);
      expect(pushTarget.remote).toBe("fork");
      await service.pushBranch({ ...remote, name: pushTarget.remote }, { ...pushTarget, url: remote.url });
      expect(await git(dir, "rev-parse", "refs/remotes/fork/main")).toBe(await git(dir, "rev-parse", "HEAD"));
    });

    it("catches the tracking ref up when the remote already has the branch", async () => {
      const { dir, service } = await clone("a");
      const before = await git(dir, "rev-parse", "HEAD");
      write(dir, "mine.md", "mine\n");
      await git(dir, "add", "-A");
      await git(dir, ...SYSTEM_GIT_IDENTITY, "commit", "-qm", "local");
      await service.pushBranch(remote, { ...target, url: remote.url });
      await git(dir, "update-ref", "refs/remotes/origin/main", before);
      await expect(service.pushBranch(remote, { ...target, url: remote.url })).resolves.toBe(false);
      expect(await git(dir, "rev-parse", "refs/remotes/origin/main")).toBe(await git(dir, "rev-parse", "HEAD"));
    });

    it("refuses to move a branch that got a commit during the checkout", async () => {
      const { dir, service } = await clone("a");
      await remoteChange(editNote);
      const realCheckout = isoGit.checkout;
      let local = "";
      const checkout = jest.spyOn(isoGit, "checkout").mockImplementation(async (args) => {
        await realCheckout(args);
        if (args.dryRun) return;
        await git(dir, ...SYSTEM_GIT_IDENTITY, "commit", "-q", "--allow-empty", "-m", "from a terminal");
        local = await git(dir, "rev-parse", "HEAD");
      });
      await expect(pull(service)).rejects.toThrow(/new commit during the pull/);
      checkout.mockRestore();
      expect(await git(dir, "rev-parse", "HEAD")).toBe(local);
    });
  });

  describe("clone", () => {
    it("lists the branches and the one HEAD points at", async () => {
      await git(seed, "push", "-q", bare, "main:refs/heads/drafts");
      expect(await serviceAt(join(root, "x")).remoteBranches(remote)).toEqual({ head: "main", branches: ["drafts", "main"] });
    });

    it("lists nothing in an empty repository", async () => {
      await git(root, "init", "-q", "--bare", "-b", "main", join(root, "empty.git"));
      const empty = { ...remote, url: remote.url.replace("remote.git", "empty.git") };
      expect(await serviceAt(join(root, "x")).remoteBranches(empty)).toEqual({ head: null, branches: [] });
    });

    it("checks the branch out, tracking origin at the real URL, and plain git agrees", async () => {
      await seedCommit("two\n");
      const dir = join(root, "cloned");
      const service = serviceAt(dir);
      const seen: string[] = [];
      const polling = setInterval(() => void service.cloneProgress().then((p) => p && seen.push(p.phase)), 1);
      await service.clone({ remote, branch: "main" });
      clearInterval(polling);

      expect(readFileSync(join(dir, "note.md"), "utf8")).toBe("two\n");
      expect(await git(dir, "status", "--porcelain")).toBe("");
      expect(await git(dir, "rev-parse", "--abbrev-ref", "main@{upstream}")).toBe("origin/main");
      expect(await git(dir, "config", "remote.origin.url")).toBe(remote.url);
      expect(await git(dir, "log", "--format=%s")).toBe("two\nseed");
      expect(await service.cloneProgress()).toBeNull();
      expect(seen).toContain("fetching");
      const target = await service.remoteTarget("push");
      expect(target).toMatchObject({ remote: "origin", url: remote.url, branch: "main", remoteRef: "refs/heads/main" });
    });

    it("clones shallow, then fetches, merges and pushes on from the one commit", async () => {
      await seedCommit("two\n");
      await seedCommit("three\n");
      const dir = join(root, "shallow");
      const service = serviceAt(dir);
      await service.clone({ remote, branch: "main", depth: 1 });
      expect(await git(dir, "rev-list", "--count", "HEAD")).toBe("1");
      const base = await git(dir, "rev-parse", "HEAD");
      const theirs = await seedCommit("four\n");
      const [fetched] = await service.fetchRefs(remote, ["refs/heads/main"]);
      expect(fetched.oid).toBe(theirs);
      expect(await service.mergeBase(base, theirs)).toBe(base);
      writeFileSync(join(dir, "other.md"), "x\n");
      await service.add({ filepath: "other.md" });
      const ours = await service.commit({ message: "ours", author: GIT_AUTHOR });
      expect(await service.mergeBase(ours, theirs)).toBe(base);
      const merged = await service.merge({ ours: "main", theirs, author: GIT_AUTHOR, message: "m" });
      await service.pushRef(remote, { ref: "refs/heads/main", oid: merged.oid!, expect: theirs });
      expect(await bareRef("refs/heads/main")).toBe(merged.oid);
      await git(bare, "fsck");
    });

    it("stops when cancelled, with Cancelled", async () => {
      const dir = join(root, "cancelled");
      const service = serviceAt(dir);
      const cloning = service.clone({ remote, branch: "main" });
      await service.cancelClone();
      await expect(cloning).rejects.toMatchObject({ code: "Cancelled" });
      expect(await service.cloneProgress()).toBeNull();
    });

    it("refuses a branch the remote doesn't have, and wants credentials", async () => {
      await expect(serviceAt(join(root, "x")).clone({ remote, branch: "nope" })).rejects.toBeInstanceOf(Error);
      await expect(serviceAt(join(root, "y")).clone({ remote: { url: remote.url }, branch: "main" })).rejects.toMatchObject({
        code: "AuthRequired",
      });
    });

    it("says why a branch has nowhere to go", async () => {
      expect(await serviceAt(join(root, "none")).remoteTarget("push")).toMatchObject({ kind: "not-a-repository" });
      const local = join(root, "local");
      await git(root, "init", "-q", "-b", "main", local);
      // A branch with no commits yet has no remote either.
      expect(await serviceAt(local).remoteTarget("push")).toMatchObject({ kind: "no-remote" });
      await git(local, ...SYSTEM_GIT_IDENTITY, "commit", "-q", "--allow-empty", "-m", "x");
      expect(await serviceAt(local).remoteTarget("push")).toMatchObject({ kind: "no-remote" });
      await git(local, "checkout", "-q", "--detach");
      expect(await serviceAt(local).remoteTarget("push")).toMatchObject({ kind: "detached" });
    });
  });

  it("runs the remote operations through createRpcGitService", async () => {
    const { dir } = await clone("a");
    const api = createGitWorkerApi(() => new NodeGitStorageHost(dir), { http });
    const service = createRpcGitService((method, args) =>
      api.gitCall({ repoPath: dir, gitDir: join(dir, ".git") }, method, args),
    );

    await service.pushRef(remote, {
      ref: "refs/notefig/x",
      oid: seedOid,
      expect: null,
    });
    expect(await service.listRemoteRefs(remote, ["refs/notefig/"])).toEqual([
      { ref: "refs/notefig/x", oid: seedOid },
    ]);
    expect(await service.fetchRefs(remote, ["refs/notefig/x"])).toEqual([
      { ref: "refs/notefig/x", oid: seedOid },
    ]);
    await expect(
      service.pushRef(remote, {
        ref: "refs/notefig/x",
        oid: seedOid,
        expect: null,
      }),
    ).rejects.toMatchObject({ name: "GitError", code: "RefConflict" });
  });
});
