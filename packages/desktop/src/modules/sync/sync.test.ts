/**
 * Sync end to end, in-process: a real bare remote (`git http-backend`),
 * real clones on disk, the real module and engine, `@notefig/git` run
 * in-process where the app runs it in the git worker, files and documents
 * over Node's fs, and a live editor where one matters.
 */
import { promises as fsp } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { defineModule, type Core } from "@notefig/core";
import type { Editor } from "@tiptap/core";
import { createTestCore } from "@/testing/test-core";
import { createTestRemote, inProcessGit, nodeFs, runGit, type TestRemote } from "@/testing/test-sync";
import { createDocuments } from "@/modules/documents";
import { createWorkspaceFiles, type WorkspaceFiles } from "@/modules/files";
import { createEditors } from "@/modules/editors";
import { projectSettingsModule } from "@/modules/project-settings";
import { createMarkdownCodec } from "@/components/editor/markdown-codec";
import { disposeEditor, getOrCreateEditor, type EditorFs } from "@/components/editor/editor-store";
import { getDocumentSync, whenDocumentSyncClean } from "@/utils/markdown-conversion";
import { IDLE_COMMIT_MS, POLL_MS, SHARED_COMMIT_MS, SHARED_POLL_MS, pollInterval, syncModule } from "@/modules/sync";
import { OFFLINE_RETURN_MS } from "./sync-engine";
import { createRemoteClone } from "@/modules/remote-clone";
import { HEARTBEAT_MS, PRESENCE_STALE_MS, SWEEP_STALE_MS } from "./sync-presence";
import { docUnits } from "./sync-units";
import * as merging from "./sync-merge";
import * as telemetry from "@/telemetry/telemetry";

// Each test runs a real remote: many `git http-backend` processes, slow
// when the whole suite runs at once.
vi.setConfig({ testTimeout: 30_000 });

const codec = createMarkdownCodec();
const editorFs: EditorFs = {
  searchContent: vi.fn(async () => []),
  exists: vi.fn(async () => []),
  writeBinaryFiles: vi.fn(async () => ({ succeeded: [], failed: [] })),
};
const SYNCED = { ".notefig/config.json": '{\n  "sync": {\n    "enabled": true\n  }\n}\n' };
const SEED = { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph.\n" };

let remote: TestRemote | null = null;
const cores: Core[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const core of cores.splice(0)) await core.dispose();
  remote?.cleanup();
  remote = null;
});

async function writeDevice(ws: string, device: { on: boolean; lastSyncedAt?: number; deviceId?: string }) {
  await fsp.writeFile(join(ws, ".git", "notefig-sync.json"), JSON.stringify({ deviceId: "dev", ...device }));
}

/** A clone open in a core. `synced`: the project syncs and this device
 *  said yes (the default); `asked`: the project syncs, no answer yet;
 *  `plain`: the project doesn't sync. */
async function setup(mode: "synced" | "asked" | "plain" = "synced", extra: Record<string, string> = {}, given?: TestRemote) {
  remote = given ?? (await createTestRemote(mode === "plain" ? { ...SEED, ...extra } : { ...SEED, ...SYNCED, ...extra }));
  const ws = await remote.clone("device-a");
  if (mode === "synced") await writeDevice(ws, { on: true });
  const fs = nodeFs();
  const filesByPath = new Map<string, WorkspaceFiles>();
  const editors = createEditors();
  const worker = inProcessGit(fs, remote.http);
  const created = vi.spyOn(worker, "create");
  const gitWorker = defineModule({ name: "gitWorker", register: () => worker });
  const goodbyes = new Set<() => Promise<void>>();
  const onQuit = (prepare: () => Promise<void>) => (goodbyes.add(prepare), () => void goodbyes.delete(prepare));
  const quit = () => Promise.all([...goodbyes].map((run) => run()));
  const core = createTestCore({
    modules: [
      defineModule({
        name: "files",
        workspace: {
          create: (ctx) => {
            const files = createWorkspaceFiles({
              workspacePath: ctx.workspace.path,
              fs,
              queryClient: new QueryClient(),
              hooks: ctx.hooks,
            });
            filesByPath.set(ctx.workspace.path, files);
            return files;
          },
          dispose: (instance) => instance.dispose(),
        },
      }),
      defineModule({
        name: "documents",
        register: (ctx) =>
          createDocuments({ fs, openFiles: () => [...filesByPath.values()], editors, hooks: ctx.hooks }),
      }),
      defineModule({ name: "editors", register: () => editors }),
      gitWorker,
      projectSettingsModule,
      syncModule,
    ],
    platform: { fs, gitHttp: { supported: true, request: remote.http.request }, ui: { onQuit } as never },
  });
  cores.push(core);
  await core.boot();
  const open = async (path: string) => {
    await core.workspace(path).open();
    const sync = core.workspace(path).sync;
    await sync.whenReady();
    await sync.syncNow();
    return sync;
  };
  const sync = await open(ws);
  return { remote, ws, fs, files: filesByPath.get(ws)!, editors, core, sync, open, created, quit, goodbyes };
}

const read = (path: string) => fsp.readFile(path, "utf8");
const tree = async (bare: string) => (await runGit(bare, ["ls-tree", "-r", "--name-only", "main"])).split("\n").sort();
const written = (core: Core, ...paths: string[]) => core.hooks.emit("files:written", { paths, source: "user" });
/** The remote's presence refs, one per line. */
const presence = (bare: string) => runGit(bare, ["for-each-ref", "--format=%(refname)", "refs/notefig"]);

describe("sync: a project's setting, each device's answer", () => {
  it("costs nothing in a project that doesn't sync until asked", async () => {
    const { sync, remote } = await setup("plain");
    expect(sync.state()).toMatchObject({ setup: "off", remote: null });
    expect(remote.requests).toEqual([]);

    await sync.inspect();
    expect(sync.state()).toMatchObject({ setup: "off", remote: { url: remote.url, branch: "main" } });
  });

  it("turns on for everyone: checks push access, commits the setting with local work", async () => {
    const { sync, remote, ws } = await setup("plain");
    await fsp.writeFile(join(ws, "local.md"), "Before sync was on.\n");
    // What older builds wrote: it would keep the new config out of the commit.
    await fsp.appendFile(join(ws, ".git", "info", "exclude"), ".notefig/\n");

    await sync.turnOn();
    await sync.syncNow();

    expect(sync.state()).toMatchObject({ setup: "on", fault: null, activity: "idle" });
    expect(remote.requests[0]).toBe("GET git-receive-pack");
    expect(JSON.parse(await runGit(remote.bare, ["show", "main:.notefig/config.json"]))).toEqual({ sync: { enabled: true } });
    expect(await runGit(remote.bare, ["show", "main:local.md"])).toBe("Before sync was on.");
    expect(JSON.parse(await read(join(ws, ".git", "notefig-sync.json")))).toMatchObject({ on: true });
    expect(await read(join(ws, ".git", "info", "exclude"))).toContain(".claude/");
    expect((await read(join(ws, ".git", "info", "exclude"))).split("\n")).not.toContain(".notefig/");
  });

  it("refuses to turn on without push access, saying what to fix", async () => {
    const { sync, remote } = await setup("plain");
    remote.mode = "unauthorized";
    await expect(sync.turnOn()).rejects.toThrow(/Paste a token with write access/);
    expect(sync.state().setup).toBe("off");
  });

  it("asks a clone of a synced project; no keeps a local copy, yes syncs", async () => {
    const { sync, remote, ws, core } = await setup("asked");
    expect(sync.state()).toMatchObject({ setup: "ask", remote: { branch: "main" } });

    await sync.decline();
    await fsp.writeFile(join(ws, "note.md"), "Mine only.\n");
    written(core, join(ws, "note.md"));
    await sync.syncNow();
    expect(sync.state().setup).toBe("declined");
    expect(await runGit(remote.bare, ["show", "main:note.md"])).not.toContain("Mine only");

    await sync.turnOn();
    await sync.syncNow();
    expect(sync.state().setup).toBe("on");
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("Mine only.");
  });

  it("stops every device when one turns it off for everyone", async () => {
    const { sync: a, remote, core, open } = await setup();
    const wsB = await remote.clone("device-b");
    await writeDevice(wsB, { on: true });
    const b = await open(wsB);

    await a.turnOffForEveryone();
    expect(a.state().setup).toBe("off");
    expect(JSON.parse(await runGit(remote.bare, ["show", "main:.notefig/config.json"]))).toEqual({ sync: { enabled: false } });

    await b.syncNow();
    await vi.waitFor(() => expect(b.state().setup).toBe("off"));
    await expect(fsp.access(join(wsB, ".git", "notefig-sync.json"))).rejects.toThrow();
    void core;
  });
});

describe("sync: a project opened from its remote", () => {
  it("clones a synced project, which asks this device; yes syncs it", async () => {
    const env = await setup("asked");
    const worker = inProcessGit(env.fs, env.remote.http);
    const clones = createRemoteClone({ supported: () => true, gitWorker: worker, fs: env.fs, ui: { documentsDir: async () => null } });
    const dest = join(env.remote.root, "opened");
    await clones.start({ url: env.remote.url, branch: "main", dest }).done;

    const sync = await env.open(dest);
    expect(sync.state()).toMatchObject({ setup: "ask", remote: { url: env.remote.url, branch: "main" } });
    await sync.turnOn();
    await fsp.writeFile(join(dest, "note.md"), "From the clone.\n");
    written(env.core, join(dest, "note.md"));
    await sync.syncNow();
    expect(sync.state()).toMatchObject({ setup: "on", fault: null });
    expect(await runGit(env.remote.bare, ["show", "main:note.md"])).toBe("From the clone.");
  });
});

describe("sync: publishing a folder with no remote", () => {
  /** An empty repository next to the test remote, and a folder to publish. */
  async function unpublished(files: Record<string, string>, init?: "repo") {
    const env = await setup("plain");
    const empty = join(env.remote.root, "empty.git");
    await runGit(env.remote.root, ["init", "-q", "--bare", "-b", "main", empty]);
    await runGit(empty, ["config", "http.receivepack", "true"]);
    const folder = join(env.remote.root, "folder");
    for (const [path, text] of Object.entries(files)) {
      await fsp.mkdir(join(folder, path, ".."), { recursive: true });
      await fsp.writeFile(join(folder, path), text);
    }
    if (init) {
      await runGit(folder, ["init", "-q", "-b", "trunk"]);
      await runGit(folder, ["add", "-A"]);
      await runGit(folder, ["commit", "-q", "-m", "history"]);
    }
    const sync = await env.open(folder);
    return { ...env, sync, folder, empty, url: env.remote.url.replace("remote.git", "empty.git") };
  }

  it("offers publishing once asked, and previews what goes without touching the folder", async () => {
    const { sync, folder, url, created } = await unpublished({ "a.md": "A\n", "notes/b.md": "B\n", ".claude/x.json": "{}", ".DS_Store": "" });
    expect(sync.state().setup).toBe("unavailable");
    await sync.inspect();
    expect(sync.state().setup).toBe("unpublished");
    // Settings asks on every open: a folder with no repository starts no git worker.
    expect(created.mock.calls.filter(([repo]) => repo.repoPath === folder)).toEqual([]);

    expect(await sync.previewPublish(url)).toEqual({ files: 3, excluded: [".DS_Store", ".claude"], branch: "main", commits: 0 });
    await expect(fsp.access(join(folder, ".git"))).rejects.toThrow();
    await expect(fsp.access(join(folder, ".notefig", "publish-preview.git"))).rejects.toThrow();
  });

  it("publishes a first commit of what's in scope, then syncs it", async () => {
    const { sync, folder, empty, url, core } = await unpublished({ "a.md": "A\n", ".claude/x.json": "{}" });
    await sync.inspect();
    await sync.publish(url);
    await sync.syncNow();

    expect(sync.state()).toMatchObject({ setup: "on", fault: null, remote: { url, branch: "main" } });
    expect(await tree(empty)).toEqual([".notefig/config.json", "a.md"]);
    expect(await runGit(folder, ["rev-parse", "--abbrev-ref", "main@{upstream}"])).toBe("origin/main");
    await fsp.writeFile(join(folder, "a.md"), "A, edited.\n");
    written(core, join(folder, "a.md"));
    await sync.syncNow();
    expect(await runGit(empty, ["show", "main:a.md"])).toBe("A, edited.");
  });

  it("pushes a repository's own history and branch", async () => {
    const { sync, folder, empty, url } = await unpublished({ "a.md": "A\n" }, "repo");
    await sync.inspect();
    expect(sync.state().setup).toBe("unpublished");
    // Its history goes with it, and the preview says so.
    expect(await sync.previewPublish(url)).toMatchObject({ files: 2, branch: "trunk", commits: 1 });

    await sync.publish(url);
    expect(sync.state()).toMatchObject({ setup: "on", remote: { branch: "trunk" } });
    expect(await runGit(empty, ["log", "--format=%s", "trunk"])).toContain("history");
    expect(await runGit(folder, ["rev-parse", "--abbrev-ref", "trunk@{upstream}"])).toBe("origin/trunk");
  });

  it("refuses a repository that isn't empty, or one it can't push to", async () => {
    const { sync, remote, folder } = await unpublished({ "a.md": "A\n" });
    await expect(sync.previewPublish(remote.url)).rejects.toThrow(/isn't empty/);
    await expect(sync.publish(remote.url)).rejects.toThrow(/isn't empty/);
    await expect(sync.previewPublish("not a url")).rejects.toThrow(/HTTPS or SSH/);
    remote.mode = "unauthorized";
    await expect(sync.publish(remote.url.replace("remote.git", "empty.git"))).rejects.toThrow(/Paste a token/);
    await expect(fsp.access(join(folder, ".git"))).rejects.toThrow();
  });
});

describe("sync: solo", () => {
  it("asks a clone whose repository carries a device answer: consent stays out of what a clone gets", async () => {
    // The project syncs, and the repo "answers" yes where older builds
    // and this one keep a device's answer; this clone still asks.
    const yes = '{"deviceId":"x","on":true}';
    const { sync } = await setup("asked", { ".notefig/sync.json": yes, "notefig-sync.json": yes });
    expect(sync.state().setup).toBe("ask");
  });

  it("follows the checked-out branch: a terminal checkout restarts sync on the new one", async () => {
    const { sync, remote, ws, core } = await setup();
    const before = await remote.tip();
    await runGit(ws, ["checkout", "-q", "-b", "draft"]);
    await sync.syncNow();
    await vi.waitFor(() => expect(sync.state().remote?.branch).toBe("draft"));
    await sync.whenReady();

    await fsp.writeFile(join(ws, "draft.md"), "On the draft.\n");
    written(core, join(ws, "draft.md"));
    await sync.syncNow();

    expect(await remote.tip("draft")).toBe(await runGit(ws, ["rev-parse", "HEAD"]));
    expect(await remote.tip()).toBe(before);
    // Present on the branch it syncs now, gone from the one it left.
    await vi.waitFor(async () => expect(await presence(remote.bare)).toBe("refs/notefig/v1/presence/draft/dev"));
  });

  it("leaves a branch that pulls from one remote branch and pushes to another to git", async () => {
    const { sync, ws } = await setup("plain");
    await runGit(ws, ["config", "branch.main.merge", "refs/heads/trunk"]);
    await sync.inspect();
    expect(sync.state()).toMatchObject({ setup: "unavailable", reason: expect.stringContaining("Sync needs them to be the same branch") });
  });

  it("finishes a pull whose write failed before committing anything, so the old file isn't pushed back", async () => {
    const { sync, remote, ws, fs } = await setup();
    const pushed = await remote.pushFromPlainGit(await remote.clone("plain"), { "image.bin": "PNG\u0000data" }, "binary");
    const image = join(ws, "image.bin");
    const realWrite = fs.writeBinaryFiles.bind(fs);
    const failing = vi.spyOn(fs, "writeBinaryFiles").mockImplementation(async (entries) =>
      entries.some((entry) => entry.path === image)
        ? { succeeded: [], failed: [{ path: image, type: "permission_denied", message: "read-only" }] }
        : realWrite(entries),
    );
    await sync.syncNow();
    expect(sync.state()).toMatchObject({ fault: "offline", detail: expect.stringContaining("image.bin") });

    failing.mockRestore();
    await sync.syncNow();
    expect(sync.state().fault).toBe(null);
    expect(await read(join(ws, "image.bin"))).toBe("PNG\u0000data");
    expect(await remote.tip()).toBe(pushed);
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
  });

  it("retries a half-done pull, merging what was saved since", async () => {
    const { sync, remote, ws, fs, core } = await setup();
    await remote.pushFromPlainGit(await remote.clone("plain"), { "a.md": "Remote a.\n", "m.bin": "PNG\u0000", "z.md": "Remote z.\n" }, "three");
    const blocked = join(ws, "m.bin");
    const realWrite = fs.writeBinaryFiles.bind(fs);
    const failing = vi.spyOn(fs, "writeBinaryFiles").mockImplementation(async (entries) =>
      entries.some((entry) => entry.path === blocked)
        ? { succeeded: [], failed: [{ path: blocked, type: "permission_denied", message: "read-only" }] }
        : realWrite(entries),
    );
    await sync.syncNow();
    expect(await read(join(ws, "a.md"))).toBe("Remote a.\n");
    expect(sync.state().fault).toBe("offline");

    // Saved while the pull waits: one it wrote already, one it hadn't.
    await fsp.writeFile(join(ws, "a.md"), "Mine since.\n");
    await fsp.writeFile(join(ws, "z.md"), "Mine too.\n");
    written(core, join(ws, "a.md"), join(ws, "z.md"));
    failing.mockRestore();
    await sync.syncNow();

    // The move finishes; the save it wrote over goes out on top, and the
    // one it hadn't reached is merged with the remote's (both added it).
    expect(sync.state()).toMatchObject({ fault: null, activity: "idle" });
    expect(await read(join(ws, "a.md"))).toBe("Mine since.\n");
    expect(await read(join(ws, "z.md"))).toBe("Remote z.\n\nMine too.\n");
    expect(await runGit(remote.bare, ["show", "main:z.md"])).toBe("Remote z.\n\nMine too.");
    expect(await runGit(remote.bare, ["show", "main:a.md"])).toBe("Mine since.");
    expect(await runGit(remote.bare, ["show", "main:m.bin"])).toBe("PNG\u0000");
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
  });

  it("closes within its deadline while a request hangs, and writes nothing after", async () => {
    const { sync, remote, ws, core } = await setup();
    const before = await runGit(ws, ["rev-parse", "HEAD"]);
    await remote.pushFromPlainGit(await remote.clone("plain"), { "note.md": "Changed elsewhere.\n" }, "elsewhere");
    const request = remote.http.request.bind(remote.http);
    let release!: () => void;
    const hung = new Promise<void>((done) => (release = done));
    remote.http.request = async (input) => {
      await hung;
      return request(input);
    };
    void sync.syncNow();
    await fsp.writeFile(join(ws, "mine.md"), "Unsaved to the remote.\n");
    written(core, join(ws, "mine.md"));

    const start = Date.now();
    await core.workspace(ws).close();
    expect(Date.now() - start).toBeLessThan(7_000);

    release();
    await new Promise((done) => setTimeout(done, 1_000));
    expect(await read(join(ws, "note.md"))).not.toBe("Changed elsewhere.\n");
    // Closing committed what was saved (that's local); the remote's change
    // never came in.
    expect(await runGit(ws, ["show", "HEAD:note.md"])).not.toBe("Changed elsewhere.");
    expect(await runGit(ws, ["log", "--format=%s", `${before}..HEAD`])).toBe("notefig: User device-a edited mine.md");
  }, 20_000);

  it("takes in a mode the file API can't set, and never commits it back: an executable bit, a symlink", async () => {
    const { sync, remote, ws, core } = await setup();
    const plain = await remote.clone("plain");
    await runGit(plain, ["update-index", "--chmod=+x", "note.md"]);
    await fsp.symlink("note.md", join(plain, "link.md"));
    await runGit(plain, ["add", "link.md"]);
    await runGit(plain, ["commit", "-q", "-m", "modes"]);
    await runGit(plain, ["push", "-q", remote.bare, "HEAD:main"]);
    await sync.syncNow();

    expect(sync.state().fault).toBe(null);
    expect(await runGit(ws, ["rev-parse", "HEAD"])).toBe(await remote.tip());
    // A symlink comes in as a file holding its target, as git writes it
    // where symlinks can't be made.
    expect(await read(join(ws, "link.md"))).toBe("note.md");
    await fsp.writeFile(join(ws, "mine.md"), "Mine.\n");
    written(core, join(ws, "mine.md"));
    await sync.syncNow();
    const listing = await runGit(remote.bare, ["ls-tree", "main"]);
    expect(listing).toMatch(/^100755 blob \w+\tnote\.md$/m);
    expect(listing).toMatch(/^120000 blob \w+\tlink\.md$/m);
    expect(listing).toMatch(/^100644 blob \w+\tmine\.md$/m);
  });

  it("takes in a file that became a folder, keeping and flagging a version of it only this device has", async () => {
    const { sync, remote, ws, core } = await setup("synced", { topics: "A file.\n" });
    remote.mode = "offline";
    await fsp.writeFile(join(ws, "topics"), "A file, mine.\n");
    written(core, join(ws, "topics"));
    await sync.syncNow();
    remote.mode = "ok";
    const plain = await remote.clone("plain");
    await runGit(plain, ["rm", "-q", "topics"]);
    await fsp.mkdir(join(plain, "topics"));
    await fsp.writeFile(join(plain, "topics", "first.md"), "In a folder.\n");
    await runGit(plain, ["add", "topics"]);
    await runGit(plain, ["commit", "-q", "-m", "folder"]);
    await runGit(plain, ["push", "-q", remote.bare, "HEAD:main"]);
    await sync.syncNow();

    expect(sync.state().fault).toBe(null);
    expect(await read(join(ws, "topics", "first.md"))).toBe("In a folder.\n");
    expect(await tree(remote.bare)).toEqual([".notefig/config.json", "note.md", "topics/first.md"]);
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
    const [lost] = sync.state().overwritten;
    expect(lost).toMatchObject({ path: "topics", text: "A file, mine.\n" });
    expect(await runGit(ws, ["show", lost!.recovery])).toBe("A file, mine.");
  });

  it("takes in a folder that became a file, keeping and flagging what only this device had in it", async () => {
    const { sync, remote, ws } = await setup("synced", { "topics/first.md": "In a folder.\n" });
    // Never committed: it stays out of the remote's change.
    await fsp.writeFile(join(ws, "topics", "draft.md"), "Only here.\n");
    const plain = await remote.clone("plain");
    await runGit(plain, ["rm", "-rq", "topics"]);
    await fsp.writeFile(join(plain, "topics"), "A file now.\n");
    await runGit(plain, ["add", "topics"]);
    await runGit(plain, ["commit", "-q", "-m", "file"]);
    await runGit(plain, ["push", "-q", remote.bare, "HEAD:main"]);
    await sync.syncNow();

    expect(sync.state().fault).toBe(null);
    expect(await read(join(ws, "topics"))).toBe("A file now.\n");
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
    expect(sync.state().overwritten).toEqual([expect.objectContaining({ path: "topics/draft.md", text: "Only here.\n" })]);
    expect(await runGit(ws, ["show", sync.state().overwritten[0]!.recovery])).toBe("Only here.");
  });

  it("never commits a file the excludes keep out, even when typing holds its merge back", async () => {
    const { sync, remote, ws, editors, core } = await setup("synced", { ".claude/plan.md": "# Plan\n\nFirst.\n\nSecond.\n" });
    const path = join(ws, ".claude", "plan.md");
    const { editor, land } = await editUnsaved(core, editors, ws, path, "# Plan\n\nFirst, mine.\n\nSecond.\n");
    await remote.pushFromPlainGit(await remote.clone("plain"), { ".claude/plan.md": "# Plan\n\nFirst.\n\nSecond, theirs.\n" }, "cli");
    await sync.syncNow();
    land();
    await vi.waitFor(async () => expect(await read(path)).toContain("mine"), { timeout: 10_000 });
    // Typing again, its save still on the way, holds the merge's write back.
    const docSync = getDocumentSync(path);
    let landAgain!: () => void;
    const again = new Promise<void>((done) => (landAgain = done));
    docSync.writer = async (markdown) => {
      await again;
      await fsp.writeFile(path, markdown);
    };
    editor.commands.setContent(codec.parse("# Plan\n\nFirst, mine again.\n\nSecond.\n"));
    docSync.pushUpdate(() => editor.getJSON());
    await sync.syncNow();
    await sync.syncNow();
    expect(await runGit(remote.bare, ["show", "main:.claude/plan.md"])).toBe("# Plan\n\nFirst.\n\nSecond, theirs.");

    // The next save is merged from where the edits started, keeping both.
    landAgain();
    await vi.waitFor(async () => expect(await read(path)).toContain("mine again"), { timeout: 10_000 });
    await sync.syncNow();
    expect(sync.state().fault).toBe(null);
    expect(await read(path)).toBe("# Plan\n\nFirst, mine again.\n\nSecond, theirs.\n");
    expect(await runGit(remote.bare, ["show", "main:.claude/plan.md"])).toBe("# Plan\n\nFirst.\n\nSecond, theirs.");
    disposeEditor(editors, path);
  });

  it("merges a file saved during the pull that commits other saved edits, rather than writing over it", async () => {
    const { sync, remote, ws } = await setup("synced", { "a.md": "A.\n" });
    const path = join(ws, "note.md");
    // Saved and not committed: the pull commits it, then fetches again.
    await fsp.writeFile(join(ws, "a.md"), "A, mine.\n");
    await remote.pushFromPlainGit(
      await remote.clone("plain"),
      { "a.md": "A.\n\nTheirs.\n", "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n" },
      "cli",
    );
    const request = remote.http.request.bind(remote.http);
    let fetches = 0;
    remote.http.request = async (input) => {
      // A save lands during that second fetch.
      if (input.method === "POST" && input.url.endsWith("git-upload-pack") && ++fetches === 2) {
        await fsp.writeFile(path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
      }
      return request(input);
    };
    await sync.syncNow();
    await sync.syncNow();

    expect(sync.state()).toMatchObject({ fault: null, overwritten: [] });
    const merged = "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.\n";
    expect(await read(path)).toBe(merged);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe(merged.trimEnd());
    expect(await runGit(remote.bare, ["show", "main:a.md"])).toBe("A, mine.\n\nTheirs.");
  });

  it("waits for an edit on its way to a file in a folder the remote turned into a file, then keeps it", async () => {
    const { sync, remote, ws, editors, core } = await setup("synced", { "topics/first.md": "# First\n\nIn a folder.\n" });
    const path = join(ws, "topics", "first.md");
    const note = join(ws, "note.md");
    const { land } = await editUnsaved(core, editors, ws, path, "# First\n\nIn a folder, mine.\n");
    const plain = await remote.clone("plain");
    await runGit(plain, ["rm", "-rq", "topics"]);
    await fsp.writeFile(join(plain, "topics"), "A file now.\n");
    await fsp.writeFile(join(plain, "note.md"), "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n");
    await runGit(plain, ["add", "-A"]);
    await runGit(plain, ["commit", "-q", "-m", "file"]);
    await runGit(plain, ["push", "-q", remote.bare, "HEAD:main"]);
    await sync.syncNow();

    // Taken in (the branch moved), but nothing cleared under the edit.
    expect(sync.state().fault).toBe(null);
    expect(await runGit(ws, ["rev-parse", "HEAD"])).toBe(await remote.tip());
    expect(await read(path)).toBe("# First\n\nIn a folder.\n");

    // Saved while the move waits: merged, not written over.
    await fsp.writeFile(note, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    land();
    await vi.waitFor(async () => expect(await read(path)).toContain("mine"), { timeout: 10_000 });
    await sync.syncNow();
    expect(await read(join(ws, "topics"))).toBe("A file now.\n");
    const [kept] = sync.state().overwritten;
    expect(kept).toMatchObject({ path: "topics/first.md", text: "# First\n\nIn a folder, mine.\n" });
    expect(await runGit(ws, ["show", kept!.recovery])).toContain("In a folder, mine.");
    await sync.syncNow();
    const merged = "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.\n";
    expect(await read(note)).toBe(merged);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe(merged.trimEnd());
    disposeEditor(editors, path);
  });

  it("never clears a folder it couldn't read", async () => {
    const { sync, remote, ws, fs } = await setup("synced", { "topics/first.md": "In a folder.\n" });
    await fsp.writeFile(join(ws, "topics", "draft.md"), "Only here.\n");
    const plain = await remote.clone("plain");
    await runGit(plain, ["rm", "-rq", "topics"]);
    await fsp.writeFile(join(plain, "topics"), "A file now.\n");
    await runGit(plain, ["add", "topics"]);
    await runGit(plain, ["commit", "-q", "-m", "file"]);
    await runGit(plain, ["push", "-q", remote.bare, "HEAD:main"]);
    const readDirectory = fs.readDirectory.bind(fs);
    // Sync's listing of the folder fails; git's own reads still work.
    const denied = vi.spyOn(fs, "readDirectory").mockImplementation(async (path, options) =>
      path.endsWith("topics") && options?.recursive
        ? ({ ok: false, error: { type: "permission_denied", path, message: "denied" } } as never)
        : readDirectory(path, options),
    );
    await sync.syncNow();

    expect(sync.state()).toMatchObject({ fault: "offline", detail: "Couldn't read topics: denied" });
    expect(await read(join(ws, "topics", "draft.md"))).toBe("Only here.\n");

    denied.mockRestore();
    await sync.syncNow();
    expect(sync.state().fault).toBe(null);
    expect(await read(join(ws, "topics"))).toBe("A file now.\n");
    expect(sync.state().overwritten).toEqual([expect.objectContaining({ path: "topics/draft.md", text: "Only here.\n" })]);
  });

  it("replays local commits into a folder the remote turned into a file, flagging them", async () => {
    const { sync, remote, ws, core } = await setup("synced", { "topics/first.md": "In a folder.\n" });
    remote.mode = "offline";
    await fsp.writeFile(join(ws, "topics", "first.md"), "In a folder, mine.\n");
    await fsp.writeFile(join(ws, "topics", "new.md"), "New here.\n");
    written(core, join(ws, "topics", "first.md"), join(ws, "topics", "new.md"));
    await sync.syncNow();
    remote.mode = "ok";
    const plain = await remote.clone("plain");
    await runGit(plain, ["rm", "-rq", "topics"]);
    await fsp.writeFile(join(plain, "topics"), "A file now.\n");
    await runGit(plain, ["add", "topics"]);
    await runGit(plain, ["commit", "-q", "-m", "file"]);
    await runGit(plain, ["push", "-q", remote.bare, "HEAD:main"]);
    await sync.syncNow();

    expect(sync.state().fault).toBe(null);
    expect(await read(join(ws, "topics"))).toBe("A file now.\n");
    expect(await tree(remote.bare)).toEqual([".notefig/config.json", "note.md", "topics"]);
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
    const flagged = sync.state().overwritten;
    expect(flagged.map((item) => item.path).sort()).toEqual(["topics/first.md", "topics/new.md"]);
    expect(await runGit(ws, ["show", flagged.find((item) => item.path === "topics/new.md")!.recovery])).toBe("New here.");
  });

  it("commits once per sitting and pushes, with the repo's identity", async () => {
    const { sync, files, remote, ws } = await setup();
    const before = await remote.tip();
    const requests = remote.requests.length;
    await files.collections.content.preload();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await files.file(join(ws, "note.md")).write("# Note\n\nEdited.\n");
    await files.file(join(ws, "note.md")).write("# Note\n\nEdited again.\n");
    await vi.advanceTimersByTimeAsync(IDLE_COMMIT_MS - 1_000);
    expect(remote.requests.length).toBe(requests);
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    await sync.syncNow();

    await vi.waitFor(async () => expect(await remote.tip()).not.toBe(before));
    expect(await runGit(remote.bare, ["log", "-1", "--format=%an <%ae>|%s"])).toBe(
      "User device-a <device-a@test.local>|notefig: User device-a edited note.md",
    );
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nEdited again.");
    expect(sync.state()).toMatchObject({ fault: null, activity: "idle" });
  });

  it("polls through a sitting without committing, and commits when it ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { sync, files, remote, ws } = await setup();
    await files.collections.content.preload();
    const head = await runGit(ws, ["rev-parse", "HEAD"]);
    await files.file(join(ws, "note.md")).write("# Note\n\nMid-sitting.\n");

    const polls = () => remote.requests.filter((r) => r.includes("upload-pack")).length;
    const before = polls();
    await vi.advanceTimersByTimeAsync(POLL_MS * 1.3);
    await vi.waitFor(() => expect(polls()).toBeGreaterThan(before));
    await vi.waitFor(() => expect(sync.state().activity).toBe("idle"));
    expect(await runGit(ws, ["rev-parse", "HEAD"])).toBe(head);

    // The poll didn't cancel the sitting's end.
    await vi.advanceTimersByTimeAsync(IDLE_COMMIT_MS);
    await vi.waitFor(async () => expect(await runGit(ws, ["rev-parse", "HEAD"])).not.toBe(head), { timeout: 5_000 });
    vi.useRealTimers();
    await sync.syncNow();
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nMid-sitting.");
  });

  it("keeps .notefig/, ignored files, agent folders and the project's excludes out", async () => {
    const { sync, remote, ws, core } = await setup();
    const write = async (path: string, text: string) => {
      await fsp.mkdir(join(ws, path, ".."), { recursive: true });
      await fsp.writeFile(join(ws, path), text);
      written(core, join(ws, path));
    };
    await write(".gitignore", "*.tmp\n");
    await write("scratch.tmp", "ignored");
    await write(".notefig/scratchpads/pad.md", "mine");
    // Committed before sync came along: it stays as the remote has it.
    await remote.pushFromPlainGit(await remote.clone("plain"), { ".claude/settings.json": "{}" }, "old");
    await sync.syncNow();
    await write(".claude/settings.json", '{"local":true}');
    await write(".claude/settings.local.json", "{}");
    await write("notes.md", "Mine.\n");
    await sync.syncNow();
    expect(await tree(remote.bare)).toEqual([".claude/settings.json", ".gitignore", ".notefig/config.json", "note.md", "notes.md"]);
    expect(await runGit(remote.bare, ["show", "main:.claude/settings.json"])).toBe("{}");
    // Deleting it here leaves it there too.
    await fsp.rm(join(ws, ".claude", "settings.json"));
    written(core, join(ws, ".claude", "settings.json"));
    await sync.syncNow();
    expect(await runGit(remote.bare, ["show", "main:.claude/settings.json"])).toBe("{}");

    await core.projectSettings.update(ws, { sync: { exclude: ["drafts/"] } });
    await sync.whenReady();
    await write("drafts/a.md", "Not yet.\n");
    await sync.syncNow();
    expect(await tree(remote.bare)).not.toContain("drafts/a.md");
  });

  it("stages many files with one index write", async () => {
    const { sync, ws, core, fs } = await setup();
    const names = Array.from({ length: 30 }, (_, n) => `batch-${n}.md`);
    await Promise.all(names.map((name) => fsp.writeFile(join(ws, name), name)));
    written(core, ...names.map((name) => join(ws, name)));
    const writes = vi.spyOn(fs, "writeBinaryFiles");
    await sync.syncNow();
    const indexWrites = writes.mock.calls.filter(([files]) => files.some((f) => /\/\.git\/index/.test(f.path)));
    expect(indexWrites.length).toBe(1);
  });

  it("scans from the last sync, not the last commit: a clone's old files aren't changes", async () => {
    const { core, ws, remote, open } = await setup();
    await core.workspace(ws).close();
    const lastSyncedAt = Date.now() - 60_000;
    await writeDevice(ws, { on: true, lastSyncedAt });
    const before = new Date(lastSyncedAt - 60_000);
    await fsp.writeFile(join(ws, "older.md"), "From before the last sync.\n");
    await fsp.utimes(join(ws, "older.md"), before, before);
    await fsp.writeFile(join(ws, "newer.md"), "Since then.\n");

    await open(ws);
    const files = await tree(remote.bare);
    expect(files).toContain("newer.md");
    expect(files).not.toContain("older.md");
  });

  it("commits and pushes what is left when the workspace closes", async () => {
    const { files, remote, ws, core } = await setup();
    await files.collections.content.preload();
    await files.file(join(ws, "note.md")).write("# Note\n\nLast words.\n");
    await core.workspace(ws).close();
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nLast words.");
  });

  it("saves and pushes an edit still in autosave, and deletes its presence ref, when the app quits", async () => {
    const { remote, ws, core, editors, quit, goodbyes, open } = await setup();
    const path = join(ws, "note.md");
    getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
    const editor = editors.markdownEditor(path)!;
    const docSync = getDocumentSync(path);
    docSync.ensureBaseline(await read(path));
    docSync.writer = async (markdown) => {
      await fsp.writeFile(path, markdown);
      written(core, path);
    };
    editor.commands.setContent(codec.parse("# Note\n\nLast words.\n"));
    docSync.pushUpdate(() => editor.getJSON());
    await quit();
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nLast words.");
    expect(await presence(remote.bare)).toBe("");

    await core.workspace(ws).close();
    await open(ws);
    expect(goodbyes.size).toBe(1);
    await core.workspace(ws).close();
    expect(goodbyes.size).toBe(0);
  });

  it("commits what changed while the app was closed, deletions included", async () => {
    const { core, ws, remote, open } = await setup();
    await core.workspace(ws).close();
    await fsp.writeFile(join(ws, "note.md"), "# Note\n\nEdited while closed.\n");
    await fsp.writeFile(join(ws, "added.md"), "Added while closed.\n");
    await open(ws);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nEdited while closed.");
    expect(await runGit(remote.bare, ["show", "main:added.md"])).toBe("Added while closed.");

    await core.workspace(ws).close();
    await fsp.rm(join(ws, "added.md"));
    await open(ws);
    expect(await tree(remote.bare)).not.toContain("added.md");
  });

  it("commits a deletion staged with `git rm` while the app was closed", async () => {
    const { core, ws, remote, open } = await setup();
    await core.workspace(ws).close();
    await fsp.writeFile(join(ws, "added.md"), "Added while closed.\n");
    await open(ws);
    expect(await tree(remote.bare)).toContain("added.md");

    // Gone from the disk and the index: only HEAD still has it.
    await core.workspace(ws).close();
    await runGit(ws, ["rm", "-q", "added.md"]);
    await open(ws);
    expect(await tree(remote.bare)).not.toContain("added.md");
  });

  it("deletes an open file another device deleted, but keeps one with an edit on its way", async () => {
    const { sync, remote, ws, editors, core } = await setup("synced", { "other.md": "# Other\n" });
    const clean = join(ws, "other.md");
    getOrCreateEditor(editors, clean, { type: "markdown", content: codec.parse(await read(clean)), basePath: ws }, editorFs);
    const path = join(ws, "note.md");
    const { land } = await editUnsaved(core, editors, ws, path, "# Note\n\nStill mine.\n");
    const plain = await remote.clone("plain");
    await runGit(plain, ["rm", "-q", "note.md", "other.md"]);
    await runGit(plain, ["commit", "-q", "-m", "gone"]);
    await runGit(plain, ["push", "-q", remote.bare, "HEAD:main"]);
    await sync.syncNow();
    await expect(fsp.access(clean)).rejects.toThrow();
    expect(await read(path)).toBe(SEED["note.md"]);
    // Another round before the save lands commits nothing of the stale copy.
    await sync.syncNow();
    expect(await tree(remote.bare)).not.toContain("note.md");

    land();
    await whenDocumentSyncClean(path);
    await sync.syncNow();
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nStill mine.");
    expect(await tree(remote.bare)).not.toContain("other.md");
  });

  it("brings a plain-git push into an open editor, keeping the caret", async () => {
    const { sync, remote, ws, editors, core } = await setup();
    const path = join(ws, "note.md");
    getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
    const editor = editors.markdownEditor(path)!;
    getDocumentSync(path).ensureBaseline(await read(path));
    const caret = editor.state.doc.child(0).nodeSize + 1 + 5;
    editor.commands.setTextSelection(caret);
    const applied = vi.fn();
    core.hooks.on("sync:remote-applied", applied);

    const plain = await remote.clone("plain");
    const pushed = await remote.pushFromPlainGit(
      plain,
      { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, edited elsewhere.\n", "docs/new.md": "A new file.\n" },
      "edit from the CLI",
    );
    await sync.syncNow();

    expect(await read(join(ws, "docs", "new.md"))).toBe("A new file.\n");
    expect(codec.serialize(editor.getJSON())).toContain("Second paragraph, edited elsewhere.");
    expect(editor.state.selection.from).toBe(caret);
    expect(applied).toHaveBeenCalledWith(expect.objectContaining({ commit: pushed }));
    expect(await runGit(ws, ["rev-parse", "HEAD"])).toBe(pushed);
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
    disposeEditor(editors, path);
  });

  it("replays local commits onto remote ones that touch other files", async () => {
    const { sync, remote, ws, core } = await setup();
    remote.mode = "offline";
    await fsp.writeFile(join(ws, "mine.md"), "Written offline.\n");
    written(core, join(ws, "mine.md"));
    await sync.syncNow();
    expect(sync.state().fault).toBe("offline");

    remote.mode = "ok";
    await remote.pushFromPlainGit(await remote.clone("plain"), { "theirs.md": "From the CLI.\n" }, "cli");
    await sync.syncNow();

    expect(sync.state().fault).toBe(null);
    expect(await tree(remote.bare)).toEqual([".notefig/config.json", "mine.md", "note.md", "theirs.md"]);
    expect(await read(join(ws, "theirs.md"))).toBe("From the CLI.\n");
  });

  it("merges a file both sides changed, flagging what a collision replaced and keeping it", async () => {
    const { sync, remote, ws, core } = await setup();
    const path = join(ws, "note.md");
    const seed = await runGit(ws, ["rev-parse", "HEAD"]);
    for (let n = 0; n < 50; n++) await runGit(ws, ["update-ref", `refs/notefig/recovery/0000000000000-${n}`, seed]);
    remote.mode = "offline";
    await fsp.writeFile(path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    written(core, path);
    await sync.syncNow();
    remote.mode = "ok";
    const theirs = await remote.pushFromPlainGit(
      await remote.clone("plain"),
      { "note.md": "# Note\n\nFirst paragraph, theirs.\n\nSecond paragraph, theirs.\n" },
      "cli",
    );
    await sync.syncNow();

    expect(sync.state().fault).toBe(null);
    const merged = "# Note\n\nFirst paragraph, theirs.\n\nSecond paragraph, theirs.\n";
    expect(await read(path)).toBe(merged);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe(merged.trimEnd());
    expect(await runGit(remote.bare, ["merge-base", "--is-ancestor", theirs, "main"])).toBe("");
    expect(await runGit(remote.bare, ["rev-list", "--merges", "--count", "main"])).toBe("0");
    const [lost] = sync.state().overwritten;
    expect(lost).toMatchObject({ path: "note.md", text: "First paragraph, mine.", recovery: expect.stringMatching(/^refs\/notefig\/recovery\/.+:note\.md$/) });

    // This side stays whole on a ref that never leaves the device; the oldest go.
    expect(await runGit(ws, ["show", lost!.recovery])).toContain("First paragraph, mine.");
    const kept = await runGit(ws, ["for-each-ref", "--format=%(refname)", "refs/notefig/recovery"]);
    expect(kept.split("\n")).toHaveLength(50);
    expect(kept).not.toContain("0000000000000-0\n");
    expect(await runGit(remote.bare, ["for-each-ref", "refs/notefig/recovery"])).toBe("");

    sync.dismissOverwritten();
    expect(sync.state().overwritten).toEqual([]);
  });

  it("merges edits to different paragraphs of one file with nothing flagged", async () => {
    const { sync, remote, ws, core } = await setup();
    const path = join(ws, "note.md");
    remote.mode = "offline";
    await fsp.writeFile(path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    written(core, path);
    await sync.syncNow();
    remote.mode = "ok";
    await remote.pushFromPlainGit(await remote.clone("plain"), { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n" }, "cli");
    await sync.syncNow();

    const merged = "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.\n";
    expect(await read(path)).toBe(merged);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe(merged.trimEnd());
    expect(sync.state().overwritten).toEqual([]);
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
  });

  it("commits a saved edit the remote also changed before merging it", async () => {
    const { sync, remote, ws } = await setup();
    const path = join(ws, "note.md");
    // Saved, and not committed yet (no save reached sync: a poll would see it).
    await fsp.writeFile(path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    await remote.pushFromPlainGit(await remote.clone("plain"), { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n" }, "cli");
    await sync.syncNow();

    expect(sync.state().fault).toBe(null);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.");
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
  });

  it("takes the remote's version of a file whose merge throws, flagging mine and reporting it", async () => {
    const { sync, remote, ws, core } = await setup();
    const path = join(ws, "note.md");
    remote.mode = "offline";
    await fsp.writeFile(path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    written(core, path);
    await sync.syncNow();
    remote.mode = "ok";
    await remote.pushFromPlainGit(
      await remote.clone("plain"),
      { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n", "other.md": "Other.\n" },
      "cli",
    );
    const boom = new Error("boom");
    const merge = vi.spyOn(merging, "mergeWon").mockRejectedValue(boom);
    const reported = vi.spyOn(telemetry, "captureError");
    await sync.syncNow();
    merge.mockRestore();

    expect(sync.state().fault).toBe(null);
    expect(reported).toHaveBeenCalledWith(boom, { boundary: "sync-merge" });
    reported.mockRestore();
    expect(await read(path)).toBe("# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n");
    expect(await read(join(ws, "other.md"))).toBe("Other.\n");
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
    const [lost] = sync.state().overwritten;
    expect(lost).toMatchObject({ path: "note.md", text: "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n" });
    expect(await runGit(ws, ["show", lost!.recovery])).toContain("First paragraph, mine.");
  });

  it("lets the branch's version of a file that isn't markdown stand, flagging mine", async () => {
    const { sync, remote, ws, core } = await setup();
    const path = join(ws, "data.txt");
    await fsp.writeFile(path, "base\n");
    written(core, path);
    await sync.syncNow();
    remote.mode = "offline";
    await fsp.writeFile(path, "mine\n");
    written(core, path);
    await sync.syncNow();
    remote.mode = "ok";
    await remote.pushFromPlainGit(await remote.clone("plain"), { "data.txt": "theirs\n" }, "cli");
    await sync.syncNow();

    expect(await read(path)).toBe("theirs\n");
    const [lost] = sync.state().overwritten;
    expect(lost).toMatchObject({ path: "data.txt", text: "mine\n" });
    expect(await runGit(ws, ["show", lost!.recovery])).toBe("mine");
  });

  it("takes the remote's version of a file the excludes keep from syncing, keeping and flagging the one edited here", async () => {
    const { sync, remote, ws } = await setup("synced", { ".claude/settings.json": "{}\n" });
    await fsp.writeFile(join(ws, ".claude", "settings.json"), '{"mine":true}\n');
    await remote.pushFromPlainGit(await remote.clone("plain"), { ".claude/settings.json": '{"theirs":true}\n', "other.md": "Other.\n" }, "cli");
    await sync.syncNow();

    expect(sync.state().fault).toBe(null);
    expect(await read(join(ws, ".claude", "settings.json"))).toBe('{"theirs":true}\n');
    expect(await read(join(ws, "other.md"))).toBe("Other.\n");
    const [lost] = sync.state().overwritten;
    expect(lost).toMatchObject({ path: ".claude/settings.json", text: '{"mine":true}\n' });
    expect(await runGit(ws, ["show", lost!.recovery])).toBe('{"mine":true}');
  });

  it("offers the remote's version of a rewritten branch, keeping this one on the device", async () => {
    const { sync, remote, ws, core } = await setup("synced", { ".claude/settings.json": "{}\n" });
    // Edited, and kept out of every commit by the excludes.
    await fsp.writeFile(join(ws, ".claude", "settings.json"), '{"mine":true}\n');
    await fsp.writeFile(join(ws, "mine.md"), "Only here.\n");
    written(core, join(ws, "mine.md"));
    await sync.syncNow();
    const before = await runGit(ws, ["rev-parse", "HEAD"]);
    const plain = await remote.clone("rewriter");
    await runGit(plain, ["checkout", "-q", "--orphan", "fresh"]);
    await runGit(plain, ["rm", "-rqf", "."]);
    for (const [file, text] of Object.entries({ ...SYNCED, "fresh.md": "A new start.\n", ".claude/settings.json": '{"theirs":true}\n' })) {
      await fsp.mkdir(join(plain, file, ".."), { recursive: true });
      await fsp.writeFile(join(plain, file), text);
    }
    await runGit(plain, ["add", "-A"]);
    await runGit(plain, ["commit", "-qm", "rewrite"]);
    await runGit(plain, ["push", "-qf", remote.bare, "fresh:main"]);
    const rewritten = await remote.tip();

    await sync.syncNow();
    expect(sync.state()).toMatchObject({ fault: "diverged" });
    expect(await read(join(ws, "mine.md"))).toBe("Only here.\n");

    sync.takeRemote();
    await vi.waitFor(() => expect(sync.state()).toMatchObject({ fault: null }), { timeout: 10_000 });
    await sync.syncNow();
    expect(await runGit(ws, ["rev-parse", "HEAD"])).toBe(rewritten);
    expect(await read(join(ws, "fresh.md"))).toBe("A new start.\n");
    await expect(fsp.access(join(ws, "mine.md"))).rejects.toThrow();
    expect(await read(join(ws, ".claude", "settings.json"))).toBe('{"theirs":true}\n');
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
    const replaced = sync.state().overwritten.map((item) => item.path);
    expect(replaced).toEqual(expect.arrayContaining(["mine.md", "note.md"]));
    const kept = sync.state().overwritten.find((item) => item.path === "note.md")!;
    expect(await runGit(ws, ["rev-parse", kept.recovery.split(":")[0]!])).toBe(before);
    const settings = sync.state().overwritten.find((item) => item.path === ".claude/settings.json")!;
    expect(settings.text).toBe('{"mine":true}\n');
    expect(await runGit(ws, ["show", settings.recovery])).toBe('{"mine":true}');
    expect(await remote.tip()).toBe(rewritten);
  });

  /** An editor on `path` with an edit whose save waits for `land()`. */
  async function editUnsaved(core: Core, editors: ReturnType<typeof createEditors>, ws: string, path: string, text: string) {
    getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
    const editor = editors.markdownEditor(path)!;
    const docSync = getDocumentSync(path);
    docSync.ensureBaseline(await read(path));
    let land!: () => void;
    const landed = new Promise<void>((done) => (land = done));
    docSync.writer = async (markdown) => {
      await landed;
      await fsp.writeFile(path, markdown);
      written(core, path);
    };
    editor.commands.setContent(codec.parse(text));
    docSync.pushUpdate(() => editor.getJSON());
    return { editor, land };
  }

  it("holds a remote change back from an editor with unsaved edits, and merges once they're saved", async () => {
    const { sync, remote, ws, editors, core } = await setup();
    const path = join(ws, "note.md");
    const { editor, land } = await editUnsaved(core, editors, ws, path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    await remote.pushFromPlainGit(await remote.clone("plain"), { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n" }, "cli");
    await sync.syncNow();

    // Held, not stopped: the editor and the file keep what they had, and
    // nothing commits the stale file over the remote's.
    expect(sync.state().fault).toBe(null);
    expect(codec.serialize(editor.getJSON())).not.toContain("theirs");
    expect(await read(path)).toBe(SEED["note.md"]);
    expect(JSON.parse(await read(join(ws, ".git", "notefig-sync.json"))).held).toHaveProperty(["note.md"]);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toContain("Second paragraph, theirs.");

    land();
    await vi.waitFor(async () => expect(await read(path)).toBe("# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.\n"), {
      timeout: 10_000,
    });
    await sync.syncNow();
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.");
    expect(codec.serialize(editor.getJSON())).toContain("Second paragraph, theirs.");
    expect(JSON.parse(await read(join(ws, ".git", "notefig-sync.json"))).held).toBeUndefined();
    expect(await runGit(ws, ["status", "--porcelain"])).toBe("");
    expect(sync.state()).toMatchObject({ fault: null, overwritten: [] });
    disposeEditor(editors, path);
  });

  it("merges a held file's save that lands while a pull is on its way, rather than writing over it", async () => {
    const { sync, remote, ws, editors, core } = await setup();
    const path = join(ws, "note.md");
    const plain = await remote.clone("plain");
    const { land } = await editUnsaved(core, editors, ws, path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    await remote.pushFromPlainGit(plain, { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n" }, "cli");
    await sync.syncNow();
    await remote.pushFromPlainGit(plain, { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n\nThird, theirs.\n" }, "cli");
    // The save lands during the next pull's fetch.
    const request = remote.http.request.bind(remote.http);
    let landed = false;
    remote.http.request = async (input) => {
      if (!landed && input.method === "POST" && input.url.endsWith("git-upload-pack")) {
        landed = true;
        land();
        await vi.waitFor(async () => expect(await read(path)).toContain("mine"));
      }
      return request(input);
    };
    await sync.syncNow();
    await sync.syncNow();

    const merged = "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.\n\nThird, theirs.\n";
    await vi.waitFor(async () => expect(await read(path)).toBe(merged), { timeout: 10_000 });
    await sync.syncNow();
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe(merged.trimEnd());
    disposeEditor(editors, path);
  });

  it("merges again when a save lands during a merge, instead of writing the older result", async () => {
    const { sync, remote, ws, editors, core } = await setup();
    const path = join(ws, "note.md");
    const { land } = await editUnsaved(core, editors, ws, path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    await remote.pushFromPlainGit(await remote.clone("plain"), { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n" }, "cli");
    await sync.syncNow();
    const real = merging.mergeWon;
    const merge = vi.spyOn(merging, "mergeWon").mockImplementationOnce(async (base, ours, theirs, won, parse) => {
      // A newer save, while the worker merges the older one.
      await fsp.writeFile(path, "# Note\n\nFirst paragraph, mine, again.\n\nSecond paragraph.\n");
      return real(base, ours, theirs, won, parse);
    });
    land();
    await vi.waitFor(() => expect(merge).toHaveBeenCalled(), { timeout: 10_000 });
    await sync.syncNow();
    await sync.syncNow();

    const merged = "# Note\n\nFirst paragraph, mine, again.\n\nSecond paragraph, theirs.\n";
    expect(await read(path)).toBe(merged);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe(merged.trimEnd());
    merge.mockRestore();
    disposeEditor(editors, path);
  });

  it("merges a held file after a restart, when its edits landed while closed", async () => {
    const { sync, remote, ws, editors, core, open } = await setup();
    const path = join(ws, "note.md");
    const { land } = await editUnsaved(core, editors, ws, path, "# Note\n\nFirst paragraph, mine.\n\nSecond paragraph.\n");
    await remote.pushFromPlainGit(await remote.clone("plain"), { "note.md": "# Note\n\nFirst paragraph.\n\nSecond paragraph, theirs.\n" }, "cli");
    await sync.syncNow();
    // Sync closes while the editor still holds its edits; their save lands
    // after it.
    await core.workspace(ws).close();
    land();
    await vi.waitFor(async () => expect(await read(path)).toContain("First paragraph, mine."));
    await whenDocumentSyncClean(path);
    disposeEditor(editors, path);

    const reopened = await open(ws);
    await reopened.syncNow();
    expect(await read(path)).toBe("# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.\n");
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nFirst paragraph, mine.\n\nSecond paragraph, theirs.");
    expect(JSON.parse(await read(join(ws, ".git", "notefig-sync.json"))).held).toBeUndefined();
    void sync;
  });

  it("asks before going on after a long time away, and goes when told", async () => {
    const { core, ws, remote, open } = await setup();
    await core.workspace(ws).close();
    await writeDevice(ws, { on: true, lastSyncedAt: Date.now() - OFFLINE_RETURN_MS - 60_000 });
    await fsp.writeFile(join(ws, "note.md"), "# Note\n\nWritten on the plane.\n");
    await remote.pushFromPlainGit(await remote.clone("bob"), { "theirs.md": "Meanwhile.\n" }, "bob's change");
    const tipWhileAway = await remote.tip();

    const sync = await open(ws);
    expect(sync.state()).toMatchObject({
      fault: "paused",
      summary: { localFiles: ["note.md"], remoteFiles: ["theirs.md"], people: ["Plain Git"] },
    });
    expect(await remote.tip()).toBe(tipWhileAway);
    await expect(fsp.access(join(ws, "theirs.md"))).rejects.toThrow();

    sync.resume();
    await vi.waitFor(
      async () => expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nWritten on the plane."),
      { timeout: 10_000 },
    );
    expect(await read(join(ws, "theirs.md"))).toBe("Meanwhile.\n");
  });

  it("stops at an auth error until resumed", async () => {
    const { sync, remote, ws, core } = await setup();
    remote.mode = "unauthorized";
    await fsp.writeFile(join(ws, "note.md"), "changed\n");
    written(core, join(ws, "note.md"));
    await sync.syncNow();
    expect(sync.state().fault).toBe("auth-error");
    const requests = remote.requests.length;
    await sync.syncNow();
    expect(remote.requests.length).toBe(requests);

    remote.mode = "ok";
    sync.resume();
    await sync.syncNow();
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("changed");
  });

  it("goes offline keeping the commit, and recovers on the next cycle", async () => {
    const { sync, remote, ws, core } = await setup();
    remote.mode = "offline";
    await fsp.writeFile(join(ws, "note.md"), "offline edit\n");
    written(core, join(ws, "note.md"));
    await sync.syncNow();
    expect(sync.state().fault).toBe("offline");
    expect(await runGit(ws, ["log", "-1", "--format=%s"])).toBe("notefig: User device-a edited note.md");

    remote.mode = "ok";
    await sync.syncNow();
    expect(sync.state().fault).toBe(null);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("offline edit");
  });

  it("re-polls after a push with no answer instead of pushing again", async () => {
    const { sync, remote, ws, core } = await setup();
    remote.mode = "hang-push";
    await fsp.writeFile(join(ws, "note.md"), "maybe landed\n");
    written(core, join(ws, "note.md"));
    await sync.syncNow();
    remote.mode = "ok";
    const pushes = () => remote.requests.filter((r) => r === "POST git-receive-pack").length;
    const before = pushes();
    await sync.syncNow();
    expect(pushes()).toBe(before);
    expect(await remote.tip()).toBe(await runGit(ws, ["rev-parse", "HEAD"]));
  });

  it("treats two clones open in one app as two devices", async () => {
    const { sync: a, remote, ws: wsA, core, open } = await setup();
    const wsB = await remote.clone("device-b");
    await writeDevice(wsB, { on: true });
    const b = await open(wsB);

    await fsp.writeFile(join(wsA, "from-a.md"), "Hello from A.\n");
    written(core, join(wsA, "from-a.md"));
    await a.syncNow();
    await b.syncNow();

    expect(await read(join(wsB, "from-a.md"))).toBe("Hello from A.\n");
    expect(await runGit(wsB, ["log", "-1", "--format=%an"])).toBe("User device-a");
  });

  it("converges two devices that edited one file at once", async () => {
    const { sync: a, remote, ws: wsA, core, open } = await setup();
    const wsB = await remote.clone("device-b");
    await writeDevice(wsB, { on: true });
    const b = await open(wsB);
    const edit = async (ws: string, text: string) => {
      await fsp.writeFile(join(ws, "note.md"), text);
      written(core, join(ws, "note.md"));
    };

    await edit(wsA, "# Note\n\nFirst paragraph, from A.\n\nSecond paragraph.\n");
    await edit(wsB, "# Note\n\nFirst paragraph.\n\nSecond paragraph, from B.\n");
    await Promise.all([a.syncNow(), b.syncNow()]);
    await a.syncNow();
    await b.syncNow();
    await a.syncNow();

    const merged = "# Note\n\nFirst paragraph, from A.\n\nSecond paragraph, from B.\n";
    expect(await read(join(wsA, "note.md"))).toBe(merged);
    expect(await read(join(wsB, "note.md"))).toBe(merged);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe(merged.trimEnd());
    expect(await runGit(remote.bare, ["rev-list", "--merges", "--count", "main"])).toBe("0");
    expect([a.state().overwritten, b.state().overwritten]).toEqual([[], []]);
  });
});

describe("sync: shared, while another device syncs the branch", () => {
  /** A second device, `b`, on the same branch, and both told of the other. */
  async function meet() {
    const first = await setup();
    const wsB = await first.remote.clone("device-b");
    await writeDevice(wsB, { on: true, deviceId: "b" });
    // B finds A's ref already there: a leftover, for all it knows, until it
    // moves. A sees B arrive, and republishes so B sees it move.
    const b = await first.open(wsB);
    await first.sync.syncNow();
    await b.syncNow();
    return { ...first, a: first.sync, b, wsB };
  }
  it("goes shared while another device syncs the branch, and solo once it leaves", async () => {
    const { a, b, remote, core, wsB } = await meet();
    expect(a.state().peers).toMatchObject([{ deviceId: "b", name: "User device-b", cursor: null }]);
    expect(b.state().peers).toMatchObject([{ deviceId: "dev", name: "User device-a", cursor: null }]);
    expect(pollInterval(a.state())).toBe(SHARED_POLL_MS);
    expect(await presence(remote.bare)).toBe("refs/notefig/v1/presence/main/b\nrefs/notefig/v1/presence/main/dev");

    await core.workspace(wsB).close();
    expect(await presence(remote.bare)).toBe("refs/notefig/v1/presence/main/dev");
    await a.syncNow();
    expect(a.state().peers).toEqual([]);
    expect(pollInterval(a.state())).toBe(POLL_MS);
  });

  it("sweeps a ref a device left standing, keeps one that moved, and drops its own replaced commits", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { sync: a, ws, remote } = await setup();
    const ref = (id: string) => `refs/notefig/v1/presence/main/${id}`;
    const ownBefore = await runGit(remote.bare, ["rev-parse", ref("dev")]);
    for (const id of ["ghost", "moving"]) await runGit(remote.bare, ["update-ref", ref(id), "main"]);
    await a.syncNow();
    vi.setSystemTime(Date.now() + SWEEP_STALE_MS);
    const identity = ["-c", "user.name=B", "-c", "user.email=b@example.com"];
    const moved = await runGit(remote.bare, [...identity, "commit-tree", "main^{tree}", "-p", "main", "-m", "{}"]);
    await runGit(remote.bare, ["update-ref", ref("moving"), moved]);
    await a.syncNow();

    expect(await presence(remote.bare)).toBe(`${ref("dev")}\n${ref("moving")}`);
    await expect(runGit(ws, ["cat-file", "-e", ownBefore])).rejects.toThrow();
  });

  it("forgets who it saw while it can't reach the remote", async () => {
    const { a, remote } = await meet();
    remote.mode = "offline";
    await a.syncNow();
    expect(a.state()).toMatchObject({ fault: "offline", peers: [] });
    expect(pollInterval(a.state())).toBe(POLL_MS * 2);
  });

  it("goes solo when the other device's ref stands still, by this device's clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { a } = await meet();
    expect(a.state().peers).toHaveLength(1);
    vi.setSystemTime(Date.now() + PRESENCE_STALE_MS);
    await a.syncNow();
    expect(a.state().peers).toEqual([]);
  });

  it("commits a save seconds after it while shared, and the other device takes it in", async () => {
    const { a, b, files, ws, wsB, remote } = await meet();
    const before = await remote.tip();
    await files.collections.content.preload();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await files.file(join(ws, "note.md")).write("# Note\n\nShared edit.\n");
    await vi.advanceTimersByTimeAsync(SHARED_COMMIT_MS);
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await remote.tip()).not.toBe(before), { timeout: 10_000 });
    await a.syncNow();
    await b.syncNow();
    expect(await read(join(wsB, "note.md"))).toBe("# Note\n\nShared edit.\n");
  });

  it("folds a sitting into one commit while shared: none while typing in a held paragraph, one once the caret leaves", async () => {
    const { a, b, editors, core, ws, wsB, remote } = await meet();
    getOrCreateEditor(editors, join(ws, "note.md"), { type: "markdown", content: codec.parse(await read(join(ws, "note.md"))), basePath: ws }, editorFs);
    const mine = editors.markdownEditor(join(ws, "note.md"))!;
    vi.spyOn(mine.view, "hasFocus").mockReturnValue(true);
    await a.syncNow();
    await b.syncNow();
    const before = await remote.tip();
    const second = () => docUnits(mine.state.doc)[2]!;
    // Typing in the second paragraph in bursts, each save announced as the
    // editor's autosave does, with pauses longer than a save takes to
    // settle; the caret stays in the paragraph. A's own polls run its cycles.
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    let typed = 0;
    for (let burst = 0; burst < 3; burst++) {
      for (let key = 0; key < 3; key++) {
        typed++;
        mine.commands.insertContentAt(second().from + 1, "x");
        mine.commands.setTextSelection(second().from + 2);
        await fsp.writeFile(join(ws, "note.md"), `# Note\n\nFirst paragraph.\n\n${"x".repeat(typed)}Second paragraph.\n`);
        written(core, join(ws, "note.md"));
        await pause(300);
      }
      await pause(SHARED_COMMIT_MS + 600);
      expect(await remote.tip()).toBe(before);
    }

    // The caret leaves what A holds: the sitting folds into one commit.
    mine.commands.setTextSelection(docUnits(mine.state.doc)[1]!.from + 1);
    await vi.waitFor(async () => expect(await remote.tip()).not.toBe(before), { timeout: 10_000, interval: 200 });
    expect(await runGit(remote.bare, ["rev-list", "--count", `${before}..main`])).toBe("1");
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nFirst paragraph.\n\nxxxxxxxxxSecond paragraph.");
    disposeEditor(editors, join(ws, "note.md"));
  });

  it("commits a sitting still folding once the other device leaves, at its next cycle", async () => {
    const { a, b, editors, core, ws, wsB, remote } = await meet();
    getOrCreateEditor(editors, join(ws, "note.md"), { type: "markdown", content: codec.parse(await read(join(ws, "note.md"))), basePath: ws }, editorFs);
    const mine = editors.markdownEditor(join(ws, "note.md"))!;
    vi.spyOn(mine.view, "hasFocus").mockReturnValue(true);
    await a.syncNow();
    await b.syncNow();
    const before = await remote.tip();
    // Typed and saved with the caret still in the paragraph: it waits to fold.
    const second = () => docUnits(mine.state.doc)[2]!;
    mine.commands.insertContentAt(second().from + 1, "Typed ");
    mine.commands.setTextSelection(second().from + 3);
    await fsp.writeFile(join(ws, "note.md"), "# Note\n\nFirst paragraph.\n\nTyped Second paragraph.\n");
    written(core, join(ws, "note.md"));

    // B goes; the caret never leaves, and nothing else is saved or blurred.
    await core.workspace(wsB).close();
    await vi.waitFor(() => expect(a.state().peers).toEqual([]), { timeout: 5_000 });
    await vi.waitFor(async () => expect(await remote.tip()).not.toBe(before), { timeout: POLL_MS * 1.2 + 3_000, interval: 250 });
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nFirst paragraph.\n\nTyped Second paragraph.");
    disposeEditor(editors, join(ws, "note.md"));
  });

  it("sends what waited for the sitting's end as soon as a poll finds someone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { sync: a, files, ws, remote, open } = await setup();
    const before = await remote.tip();
    await files.collections.content.preload();
    await files.file(join(ws, "note.md")).write("# Note\n\nWaiting for the sitting.\n");
    const wsB = await remote.clone("device-b");
    await writeDevice(wsB, { on: true, deviceId: "b" });
    await open(wsB);
    await vi.advanceTimersByTimeAsync(POLL_MS * 1.3);
    vi.useRealTimers();
    await vi.waitFor(() => expect(a.state().peers).toHaveLength(1), { timeout: 10_000 });
    await vi.waitFor(async () => expect(await remote.tip()).not.toBe(before), { timeout: 10_000 });
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nWaiting for the sitting.");
  });

  it("syncs solo when the remote refuses this device's presence ref, trying it once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    remote = await createTestRemote({ ...SEED, ...SYNCED });
    const hook = join(remote.bare, "hooks", "pre-receive");
    await fsp.writeFile(hook, '#!/bin/sh\nwhile read old new ref; do case "$ref" in refs/notefig/*/dev) exit 1;; esac; done\n', { mode: 0o755 });
    const { sync: a, ws, core, open } = await setup("synced", {}, remote);
    const wsB = await remote.clone("device-b");
    await writeDevice(wsB, { on: true, deviceId: "b" });
    const b = await open(wsB);
    await fsp.writeFile(join(ws, "note.md"), "# Note\n\nStill syncs.\n");
    written(core, join(ws, "note.md"));
    await a.syncNow();
    await b.syncNow();
    await a.syncNow();

    // B can be seen, but A can't: A stays solo rather than share one way.
    expect(a.state()).toMatchObject({ fault: null, peers: [] });
    expect(b.state().peers).toEqual([]);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe("# Note\n\nStill syncs.");
    expect(await presence(remote.bare)).toBe("refs/notefig/v1/presence/main/b");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("shows each device which block the other is in, named, through a plugin only while shared", async () => {
    const { a, b, editors, core, ws, wsB } = await meet();
    const open = async (path: string) => {
      getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
      return editors.markdownEditor(path)!;
    };
    const carets = (editor: Editor) => editor.state.plugins.some((plugin) => (plugin as unknown as { key: string }).key === "syncPeers$");
    const [mine, theirs] = [await open(join(ws, "note.md")), await open(join(wsB, "note.md"))];
    vi.spyOn(mine.view, "hasFocus").mockReturnValue(true);
    const [, , second] = docUnits(mine.state.doc);
    mine.commands.setTextSelection(second.from + 1 + 6);

    await a.syncNow();
    expect(carets(mine)).toBe(true);
    await vi.waitFor(
      async () => {
        await a.syncNow();
        await b.syncNow();
        expect(b.state().peers[0].cursor).toMatchObject({ path: "note.md", unit: 2, key: expect.any(String) });
      },
      { timeout: 10_000 },
    );
    const there = theirs.view.dom.querySelector<HTMLElement>(".sync-here");
    expect(there?.textContent).toBe("Second paragraph.");
    expect(there?.dataset.syncNames).toBe("User device-a");
    // Its colour came in the same heartbeat commit.
    expect(b.state().peers[0].colour).toMatch(/^#[0-9a-f]{6}$/);

    await core.workspace(wsB).close();
    await a.syncNow();
    expect(carets(mine)).toBe(false);
    disposeEditor(editors, join(ws, "note.md"));
    disposeEditor(editors, join(wsB, "note.md"));
  });

  it("keeps a unit one device is editing off the other's editor and agents, until it's done", async () => {
    const { a, b, editors, core, ws, wsB } = await meet();
    const open = async (path: string) => {
      getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
      return editors.markdownEditor(path)!;
    };
    const [mine, theirs] = [await open(join(ws, "note.md")), await open(join(wsB, "note.md"))];
    vi.spyOn(mine.view, "hasFocus").mockReturnValue(true);
    vi.spyOn(theirs.view, "hasFocus").mockReturnValue(true);
    await a.syncNow();
    await b.syncNow();
    const second = (editor: Editor) => docUnits(editor.state.doc)[2]!;
    // B's caret sits in the paragraph A is about to take.
    theirs.commands.setTextSelection(second(theirs).from + 3);
    mine.commands.insertContentAt(second(mine).from + 1, "Typed ");
    expect(mine.state.doc.textBetween(second(mine).from, second(mine).to)).toBe("Typed Second paragraph.");

    await vi.waitFor(
      async () => {
        await a.syncNow();
        await b.syncNow();
        expect(theirs.view.dom.querySelector(".sync-held")?.textContent).toBe("Second paragraph.");
      },
      { timeout: 10_000 },
    );
    const held = theirs.view.dom.querySelector<HTMLElement>(".sync-held")!;
    expect(held.title).toBe("User device-a is editing this");
    expect(held.style.getPropertyValue("--sync-holder")).toMatch(/^#[0-9a-f]{6}$/);
    // Your own claims show nothing.
    expect(mine.view.dom.querySelector(".sync-held")).toBeNull();
    // B's caret moved on to just after it, and typing there is refused.
    await vi.waitFor(() => expect(theirs.state.selection.head).toBeGreaterThan(second(theirs).to));
    const before = theirs.state.doc;
    theirs.commands.insertContentAt(second(theirs).from + 1, "Bob was here ");
    expect(theirs.state.doc).toBe(before);
    // B's agents: refused on A's unit, before anything is written; free elsewhere.
    const refused = await b.claimWrite(join(wsB, "note.md"), (text) => text.replace("Second paragraph.", "Rewritten."));
    expect(refused).toMatch(/^Refused: User device-a is editing paragraphs of note\.md this edit touches\. Nothing was written\./);
    expect(await b.claimWrite(join(wsB, "note.md"), (text) => text.replace("First paragraph.", "Agent's."))).toBeNull();
    expect(b.state().peers[0]!.claims).toEqual([{ path: "note.md", keys: expect.any(Array), agent: false }]);

    // A's caret leaves, and its edit is on the branch: B may edit it again.
    mine.commands.setTextSelection(1);
    await vi.waitFor(
      async () => {
        await a.syncNow();
        await b.syncNow();
        expect(theirs.view.dom.querySelector(".sync-held")).toBeNull();
      },
      { timeout: 10_000, interval: 200 },
    );
    await core.workspace(wsB).close();
    disposeEditor(editors, join(ws, "note.md"));
    disposeEditor(editors, join(wsB, "note.md"));
  });

  it("keeps the text of the device that won a unit both took at once, though the other's reached the branch first", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { a, b, editors, core, ws, wsB, remote } = await meet();
    const open = async (path: string) => {
      getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
      return editors.markdownEditor(path)!;
    };
    const [mine, theirs] = [await open(join(ws, "note.md")), await open(join(wsB, "note.md"))];
    vi.spyOn(mine.view, "hasFocus").mockReturnValue(true);
    vi.spyOn(theirs.view, "hasFocus").mockReturnValue(true);
    await a.syncNow();
    await b.syncNow();
    const second = (editor: Editor) => docUnits(editor.state.doc)[2]!;
    const save = async (editor: Editor, path: string) => {
      await fsp.writeFile(path, codec.serialize(editor.getJSON()));
      written(core, path);
    };
    // Both type at the end of the second paragraph before either polls.
    // "b" < "dev": B holds it.
    theirs.commands.setTextSelection(second(theirs).to - 1);
    theirs.commands.insertContentAt(second(theirs).to - 1, " Bob");
    mine.commands.setTextSelection(second(mine).to - 1);
    mine.commands.insertContentAt(second(mine).to - 1, " Ada");
    await save(mine, join(ws, "note.md"));
    await save(theirs, join(wsB, "note.md"));
    // A's commit reaches the branch first, its claim still out.
    await vi.waitFor(
      async () => {
        await a.syncNow();
        expect(await runGit(remote.bare, ["show", "main:note.md"])).toContain("Second paragraph. Ada");
      },
      { timeout: 10_000, interval: 200 },
    );
    await vi.waitFor(
      async () => {
        vi.setSystemTime(Date.now() + 3_000);
        await b.syncNow();
        await a.syncNow();
        expect(await runGit(remote.bare, ["show", "main:note.md"])).toContain("Second paragraph. Bob");
        expect(mine.state.doc.textContent).toContain("Second paragraph. Bob");
      },
      { timeout: 10_000, interval: 200 },
    );
    expect(theirs.state.doc.textContent).toContain("Second paragraph. Bob");
    // B's text was never lost, so nothing of it is flagged.
    expect(b.state().overwritten).toEqual([]);
    disposeEditor(editors, join(ws, "note.md"));
    disposeEditor(editors, join(wsB, "note.md"));
  });

  it("shows what one device is typing in the other's editor before it's committed, and drops it once it is", async () => {
    const { a, b, editors, core, ws, wsB, remote } = await meet();
    const open = async (path: string) => {
      getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
      return editors.markdownEditor(path)!;
    };
    const [mine, theirs] = [await open(join(ws, "note.md")), await open(join(wsB, "note.md"))];
    vi.spyOn(mine.view, "hasFocus").mockReturnValue(true);
    await a.syncNow();
    await b.syncNow();
    const second = (editor: Editor) => docUnits(editor.state.doc)[2]!;
    mine.commands.insertContentAt(second(mine).from + 1, "Typed ");
    mine.commands.setTextSelection(second(mine).from + 1 + 3);
    // Saved, as the autosave would, but not announced: nothing commits it.
    await fsp.writeFile(join(ws, "note.md"), "# Note\n\nFirst paragraph.\n\nTyped Second paragraph.\n");

    await vi.waitFor(
      async () => {
        await a.syncNow();
        await b.syncNow();
        expect(theirs.view.dom.querySelector(".sync-wip")?.textContent).toBe("Typed Second paragraph.");
      },
      { timeout: 10_000 },
    );
    // Drawn, never written: B's doc, its file and the branch have the old text.
    expect(theirs.state.doc.textBetween(second(theirs).from, second(theirs).to)).toBe("Second paragraph.");
    expect(await read(join(wsB, "note.md"))).toBe(SEED["note.md"]);
    expect(await runGit(remote.bare, ["show", "main:note.md"])).toBe(SEED["note.md"].trimEnd());
    expect(theirs.view.dom.querySelector(".sync-wip-hidden")?.textContent).toBe("Second paragraph.");
    // What arrived is washed in A's colour: the words A added, nothing else.
    expect(theirs.view.dom.querySelector(".sync-wip .sync-wash")?.textContent).toBe("Typed ");
    // A is named on the block A is in, once.
    await vi.waitFor(async () => {
      await a.syncNow();
      await b.syncNow();
      const there = theirs.view.dom.querySelectorAll<HTMLElement>("[data-sync-names]");
      expect([...there].map((el) => [el.dataset.syncNames, el.querySelector(".sync-wip")?.textContent])).toEqual([
        ["User device-a", "Typed Second paragraph."],
      ]);
    });

    // A unit A makes shows under the one before it.
    mine.commands.insertContentAt(second(mine).to, { type: "paragraph", content: [{ type: "text", text: "A new one." }] });
    await fsp.writeFile(join(ws, "note.md"), "# Note\n\nFirst paragraph.\n\nTyped Second paragraph.\n\nA new one.\n");
    await vi.waitFor(
      async () => {
        await a.syncNow();
        await b.syncNow();
        expect(theirs.view.dom.querySelector(".sync-wip-new")?.textContent).toBe("A new one.");
      },
      { timeout: 10_000 },
    );
    expect(theirs.view.dom.querySelector(".sync-wip-new .sync-wash")?.textContent).toBe("A new one.");

    // Committed and taken in: the text is B's own, and nothing is drawn over it.
    written(core, join(ws, "note.md"));
    await vi.waitFor(
      async () => {
        await a.syncNow();
        await b.syncNow();
        expect(theirs.state.doc.textContent).toContain("Typed Second paragraph.A new one.");
        expect(theirs.view.dom.querySelector(".sync-wip, .sync-wip-hidden")).toBeNull();
      },
      { timeout: 10_000 },
    );
    disposeEditor(editors, join(ws, "note.md"));
    disposeEditor(editors, join(wsB, "note.md"));
  });

  it("keeps a paragraph held, and draws it once, while its holder types past what's on the branch", async () => {
    const { a, b, editors, core, ws, wsB } = await meet();
    const open = async (path: string) => {
      getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
      return editors.markdownEditor(path)!;
    };
    const [mine, theirs] = [await open(join(ws, "note.md")), await open(join(wsB, "note.md"))];
    vi.spyOn(mine.view, "hasFocus").mockReturnValue(true);
    await a.syncNow();
    await b.syncNow();
    const unit = (editor: Editor, n: number) => docUnits(editor.state.doc)[n]!;
    const save = (text: string) => fsp.writeFile(join(ws, "note.md"), `# Note\n\nFirst paragraph.\n\n${text}\n`);
    // A edits a paragraph and starts one, and that much is committed and taken in.
    mine.commands.insertContentAt(unit(mine, 2).from + 1, "Typed ");
    mine.commands.insertContentAt(unit(mine, 2).to, { type: "paragraph", content: [{ type: "text", text: "Fresh." }] });
    await save("Typed Second paragraph.\n\nFresh.");
    written(core, join(ws, "note.md"));
    await vi.waitFor(
      async () => {
        await a.syncNow();
        await b.syncNow();
        expect(theirs.state.doc.textContent).toContain("Typed Second paragraph.Fresh.");
      },
      { timeout: 10_000 },
    );
    // A types on in both, past the commit. Each save is announced, as the
    // editor's are, so none is committed while A keeps typing: A's own poll
    // runs its cycles, and the commit waits for a pause.
    mine.commands.insertContentAt(unit(mine, 2).from + 1, "More ");
    mine.commands.insertContentAt(unit(mine, 3).to - 1, " Again.");
    mine.commands.setTextSelection(unit(mine, 3).to - 1);
    await save("More Typed Second paragraph.\n\nFresh. Again.");

    await vi.waitFor(
      async () => {
        written(core, join(ws, "note.md"));
        await b.syncNow();
        const drawn = [...theirs.view.dom.querySelectorAll(".sync-wip")].map((el) => el.textContent);
        expect(drawn).toEqual(["More Typed Second paragraph.", "Fresh. Again."]);
      },
      { timeout: 10_000, interval: 300 },
    );
    // Still typing: nothing of it is on the branch yet.
    expect(theirs.state.doc.textContent).toContain("Typed Second paragraph.Fresh.");
    // Each drawn over its own paragraph here, which stays held: none twice.
    expect(theirs.view.dom.querySelectorAll(".sync-wip-new")).toHaveLength(0);
    expect([...theirs.view.dom.querySelectorAll(".sync-held .sync-wip-hidden")].map((el) => el.textContent)).toEqual([
      "Typed Second paragraph.",
      "Fresh.",
    ]);
    const before = theirs.state.doc;
    theirs.commands.insertContentAt(unit(theirs, 3).from + 1, "Bob ");
    expect(theirs.state.doc).toBe(before);
    disposeEditor(editors, join(ws, "note.md"));
    disposeEditor(editors, join(wsB, "note.md"));
  });

  it("settles two devices taking one unit at once: the lower id holds it, the other moves on", async () => {
    const { a, b, editors, ws, wsB } = await meet();
    const open = async (path: string) => {
      getOrCreateEditor(editors, path, { type: "markdown", content: codec.parse(await read(path)), basePath: ws }, editorFs);
      return editors.markdownEditor(path)!;
    };
    const [mine, theirs] = [await open(join(ws, "note.md")), await open(join(wsB, "note.md"))];
    vi.spyOn(mine.view, "hasFocus").mockReturnValue(true);
    vi.spyOn(theirs.view, "hasFocus").mockReturnValue(true);
    await a.syncNow();
    await b.syncNow();
    const second = (editor: Editor) => docUnits(editor.state.doc)[2]!;
    mine.commands.insertContentAt(second(mine).from + 1, "A: ");
    theirs.commands.insertContentAt(second(theirs).from + 1, "B: ");
    // A's typing is saved, as the autosave would, so its presence carries it.
    await fsp.writeFile(join(ws, "note.md"), "# Note\n\nFirst paragraph.\n\nA: Second paragraph.\n");
    await vi.waitFor(
      async () => {
        await a.syncNow();
        await b.syncNow();
        // "b" < "dev": B holds it, and A's text waits for the merge.
        expect(mine.view.dom.querySelector(".sync-held")?.textContent).toBe("A: Second paragraph.");
      },
      { timeout: 10_000 },
    );
    expect(theirs.view.dom.querySelector(".sync-held")).toBeNull();
    // The winner sees its own text, never the other's drawn over it.
    expect(theirs.view.dom.querySelector(".sync-wip, .sync-wip-hidden")).toBeNull();
    await vi.waitFor(() => expect(mine.state.selection.head).toBeGreaterThan(second(mine).to));
    await vi.waitFor(async () => {
      await a.syncNow();
      expect(a.state().peers[0]!.claims).toHaveLength(1);
      await b.syncNow();
      expect(b.state().peers[0]!.claims).toEqual([]);
    });
    disposeEditor(editors, join(ws, "note.md"));
    disposeEditor(editors, join(wsB, "note.md"));
  });

  it("shows a device whose presence commit is malformed, but nothing it claims", async () => {
    const { sync, remote } = await setup();
    const tree = await runGit(remote.bare, ["rev-parse", "main^{tree}"]);
    const forged = JSON.stringify({ name: 42, colour: "red;background:url(x)", cursor: { path: 42, unit: -1, offset: "0" } });
    const oid = await runGit(remote.bare, ["commit-tree", tree, "-p", "main", "-m", forged]);
    await runGit(remote.bare, ["update-ref", "refs/notefig/v1/presence/main/x", oid]);
    await sync.syncNow();
    expect(sync.state().peers).toEqual([{ deviceId: "x", name: null, colour: null, cursor: null, claims: [], wip: null }]);
  });

  it("goes by a peer's cursor's place, not a malformed key it sends", async () => {
    const { sync, remote } = await setup();
    const tree = await runGit(remote.bare, ["rev-parse", "main^{tree}"]);
    const forged = JSON.stringify({ name: "Bob", cursor: { path: "note.md", unit: 1, key: "<b>.x" } });
    const oid = await runGit(remote.bare, ["commit-tree", tree, "-p", "main", "-m", forged]);
    await runGit(remote.bare, ["update-ref", "refs/notefig/v1/presence/main/x", oid]);
    await sync.syncNow();
    expect(sync.state().peers[0]?.cursor).toEqual({ path: "note.md", unit: 1 });
  });

  it("keeps its presence after a passing failure to push it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { sync, remote } = await setup();
    const ref = "refs/notefig/v1/presence/main/dev";
    const first = await runGit(remote.bare, ["rev-parse", ref]);
    vi.setSystemTime(Date.now() + HEARTBEAT_MS);
    remote.mode = "throttle-push";
    await sync.syncNow();
    expect(await runGit(remote.bare, ["rev-parse", ref])).toBe(first);
    remote.mode = "ok";
    await sync.syncNow();
    expect(await runGit(remote.bare, ["rev-parse", ref])).not.toBe(first);
  });
});

