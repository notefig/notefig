import { describe, expect, it } from "vitest";
import {
  BUILT_IN_HARNESSES,
  type ContentBlock,
  type HarnessDefinition,
} from "@notefig/shared/agent";
import type {
  CatalogProbeIo,
  HarnessCatalog,
  HarnessInvokeContext,
} from "./adapter";
import { testHarnesses } from "@/testing/test-harnesses";
import { createHarnessAdapters, harnessLogo } from "./harness-adapters";
import { needsSignIn, placeCommands, toolCallTitle } from "./adapter";
import { devinCompactionOf } from "./devin";

const adapters = () =>
  createHarnessAdapters({ harnesses: testHarnesses() });
const { adapterFor } = adapters();

/** The host supplies the app dir from its own source of truth; the tests
 *  pick an arbitrary name and assert the adapters thread it through. */
const APP_DIR = ".notefig";

const harness = (id: string): HarnessDefinition =>
  BUILT_IN_HARNESSES.find((entry) => entry.id === id)!;

/** The relay as mcp_bridge.rs mints it: a constant command, a per-task port
 *  in the args and a per-task token in the env. */
const relay = (port = "61234", token = "tok-1") => ({
  name: "notefig",
  command: "/Applications/Notefig.app/notefig",
  args: ["--mcp-stdio-relay", port],
  env: [{ name: "NOTEFIG_MCP_TOKEN", value: token }],
});

/** A context whose filesystem records instead of writing. */
const context = (overrides: Partial<HarnessInvokeContext> = {}) => {
  const written: { path: string; content: string }[] = [];
  const warnings: string[] = [];
  const ctx: HarnessInvokeContext = {
    workspacePath: "/ws",
    joinPath: (...parts) => parts.join("/"),
    appDir: APP_DIR,
    harnessEnv: {},
    gateWrites: false,
    mcpServer: relay(),
    writeFiles: async (files) => {
      written.push(...files);
      return { failed: [] };
    },
    warn: (label) => {
      warnings.push(label);
    },
    ...overrides,
  };
  return { ctx, written, warnings };
};

const invoke = (id: string, overrides: Partial<HarnessInvokeContext> = {}) => {
  const { ctx, written, warnings } = context(overrides);
  return adapterFor(harness(id))
    .onInvoke(ctx)
    .then((prep) => ({ prep, written, warnings }));
};

describe("harness adapters", () => {
  it("puts a session-new harness's server on the wire and nowhere else", async () => {
    const { prep, written } = await invoke("claude-code");

    expect(prep.passThroughSessionNew).toBe(true);
    expect(prep.env).toEqual({});
    expect(written).toEqual([]);
  });

  it("gives a none harness nothing at all", async () => {
    const { prep, written } = await invoke("gemini-cli");

    expect(prep).toEqual({
      env: {},
      passThroughSessionNew: false,
      sessionParams: {},
    });
    expect(written).toEqual([]);
  });

  it("gives a custom harness the generic adapter its registration mode names", async () => {
    const custom = (
      mcpRegistration: HarnessDefinition["mcpRegistration"],
    ): HarnessDefinition => ({
      ...harness("gemini-cli"),
      id: "custom:lab",
      command: "lab-acp",
      mcpRegistration,
    });
    const prepFor = (mode: HarnessDefinition["mcpRegistration"]) =>
      adapterFor(custom(mode)).onInvoke(context().ctx);

    expect((await prepFor("session-new")).passThroughSessionNew).toBe(true);
    expect((await prepFor("opencode-config")).env).toHaveProperty(
      "OPENCODE_CONFIG_CONTENT",
    );
    expect((await prepFor("devin-config")).sessionParams).toHaveProperty(
      "additionalDirectories",
    );
    expect(await prepFor("none")).toEqual({
      env: {},
      passThroughSessionNew: false,
      sessionParams: {},
    });
  });

  it("hands OpenCode inline config in the env, touching no disk", async () => {
    const { prep, written } = await invoke("opencode");

    const config = JSON.parse(prep.env.OPENCODE_CONFIG_CONTENT);
    expect(config.mcp.notefig).toEqual({
      type: "local",
      command: [
        "/Applications/Notefig.app/notefig",
        "--mcp-stdio-relay",
        "61234",
      ],
      enabled: true,
      environment: { NOTEFIG_MCP_TOKEN: "tok-1" },
    });
    expect(written).toEqual([]);
    expect(prep.passThroughSessionNew).toBe(false);
  });

  it("deep-merges a harness-env OPENCODE_CONFIG_CONTENT under our entry", async () => {
    const { prep } = await invoke("opencode", {
      harnessEnv: {
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          theme: "user-theme",
          mcp: {
            userServer: { type: "remote", url: "https://x.example" },
            // Collides with the entry we inject: nested keys merge, our
            // scalars win, foreign keys survive.
            notefig: { enabled: false, timeout: 99 },
          },
        }),
      },
    });

    const config = JSON.parse(prep.env.OPENCODE_CONFIG_CONTENT);
    expect(config.theme).toBe("user-theme");
    expect(config.mcp.userServer.url).toBe("https://x.example");
    expect(config.mcp.notefig.enabled).toBe(true); // ours wins the collision
    expect(config.mcp.notefig.timeout).toBe(99); // theirs survives the merge
  });

  it("degrades unparseable harness config to an empty base", async () => {
    const { prep } = await invoke("opencode", {
      harnessEnv: { OPENCODE_CONFIG_CONTENT: "{not json" },
    });

    expect(
      JSON.parse(prep.env.OPENCODE_CONFIG_CONTENT).mcp.notefig,
    ).toBeDefined();
  });

  it("writes devin a config in the app dir that names no task-specific value", async () => {
    const { prep, written } = await invoke("devin");

    expect(written).toHaveLength(1);
    expect(written[0].path).toBe(`/ws/${APP_DIR}/.devin/mcp_config.local.json`);
    // Every per-task value is a reference devin expands from the spawn env —
    // that indirection is what lets one file serve every session in the
    // workspace without two tasks clobbering each other's relay.
    expect(JSON.parse(written[0].content).mcpServers.notefig).toEqual({
      command: "/Applications/Notefig.app/notefig",
      args: ["${env:NOTEFIG_MCP_ARG_0}", "${env:NOTEFIG_MCP_ARG_1}"],
      env: { NOTEFIG_MCP_TOKEN: "${env:NOTEFIG_MCP_TOKEN}" },
    });
    expect(prep.env).toEqual({
      NOTEFIG_MCP_ARG_0: "--mcp-stdio-relay",
      NOTEFIG_MCP_ARG_1: "61234",
      NOTEFIG_MCP_TOKEN: "tok-1",
    });
    expect(prep.passThroughSessionNew).toBe(false);
  });

  it("writes the same devin file for every task, whatever its relay", async () => {
    const first = await invoke("devin");
    const second = await invoke("devin", {
      mcpServer: relay("62000", "tok-2"),
    });

    expect(second.written[0].content).toBe(first.written[0].content);
    expect(second.prep.env).not.toEqual(first.prep.env);
  });

  it("degrades a failed devin write to a spawn without app tools", async () => {
    const { prep, warnings } = await invoke("devin", {
      writeFiles: async () => ({ failed: [{ message: "disk full" }] }),
    });

    expect(prep).toEqual({
      env: {},
      passThroughSessionNew: false,
      sessionParams: {},
    });
    expect(warnings).toHaveLength(1);
  });

  it("names the app dir in devin's session so the toolbox sees that file", async () => {
    // The model's tool set is assembled from the SESSION's config scopes —
    // a config the process can merely discover connects but never reaches
    // the toolbox — so the session must claim the app dir explicitly.
    const { prep } = await invoke("devin");

    expect(prep.sessionParams).toEqual({
      additionalDirectories: [`/ws/${APP_DIR}`],
    });
  });

  it("preps nothing when there is no endpoint", async () => {
    for (const id of ["claude-code", "opencode", "devin", "gemini-cli"]) {
      const { prep, written } = await invoke(id, { mcpServer: undefined });
      expect(prep).toEqual({
        env: {},
        passThroughSessionNew: false,
        sessionParams: {},
      });
      expect(written).toEqual([]);
    }
  });

  it("only puts a non-stdio server on the wire — no dialect can write one", async () => {
    const http = {
      name: "notefig",
      type: "http" as const,
      url: "https://x.example",
      headers: [],
    };

    const passthrough = await invoke("claude-code", { mcpServer: http });
    expect(passthrough.prep.passThroughSessionNew).toBe(true);
    expect(passthrough.written).toEqual([]);
    for (const id of ["opencode", "devin"]) {
      const { prep, written } = await invoke(id, { mcpServer: http });
      expect(prep).toEqual({
        env: {},
        passThroughSessionNew: false,
        sessionParams: {},
      });
      expect(written).toEqual([]);
    }
  });
});

describe("compaction", () => {
  it("knows each built-in's compact command, and none for a custom harness's own", () => {
    const { compactCommand } = adapters();
    expect(compactCommand("claude-code")).toBe("compact");
    expect(compactCommand("opencode")).toBe("compact");
    expect(compactCommand("devin")).toBe("compact");
    expect(compactCommand("gemini-cli")).toBeNull();
    expect(compactCommand("custom:gone")).toBeNull();
  });

  it("reads Devin's compaction notifications, and nothing else", () => {
    const method = "_cognition.ai/compaction";
    expect(devinCompactionOf(method, { status: "started" })).toEqual({ status: "in_progress" });
    expect(devinCompactionOf(method, { status: "completed", summary: "s" })).toEqual({
      status: "completed",
      summary: "s",
    });
    expect(
      devinCompactionOf(method, {
        status: "completed",
        summary: "Full conversation history saved at /x.md.\nSummary:\n<summary>\n## Overview\nhi\n</summary>",
      }),
    ).toEqual({ status: "completed", summary: "## Overview\nhi" });
    expect(devinCompactionOf(method, { status: "completed" })).toEqual({ status: "completed" });
    expect(devinCompactionOf(method, { status: "failed", error: "no" })).toEqual({
      status: "failed",
      error: "no",
    });
    expect(devinCompactionOf(method, { status: "later" })).toBeNull();
    expect(devinCompactionOf("_cognition.ai/output", { status: "started" })).toBeNull();
  });
});

describe("usage reporting", () => {
  it("knows what the built-ins report, and believes the data over the table", () => {
    const { reporting } = adapters();
    expect(reporting("claude-code")).toEqual({ cost: true, limits: true });
    expect(reporting("opencode")).toEqual({ cost: true, limits: false });
    expect(reporting("devin")).toEqual({ cost: false, limits: false });
    expect(reporting("gemini-cli")).toEqual({ cost: false, limits: false });
    expect(reporting("custom:1", { cost: true })).toEqual({ cost: true, limits: false });
    expect(reporting("devin", { limits: true })).toEqual({ cost: false, limits: true });
  });

  it("declares nothing for a custom harness, whichever built-in's tools it borrows", () => {
    const custom = { ...harness("claude-code"), id: "custom:lab" };
    const reporting = createHarnessAdapters({
      harnesses: { configured: () => [...BUILT_IN_HARNESSES, custom] },
    }).reporting;
    expect(reporting("custom:lab")).toEqual({ cost: false, limits: false });
    expect(reporting("custom:lab", { cost: true })).toEqual({ cost: true, limits: false });
  });
});

describe("logos", () => {
  it("gives each built-in its own mark, and a custom harness none", () => {
    const marks = BUILT_IN_HARNESSES.map((built) => harnessLogo(built.id));
    expect(marks.every((mark) => mark && mark.paths.length > 0)).toBe(true);
    expect(new Set(marks.map((mark) => mark?.paths[0].d)).size).toBe(marks.length);
    expect(harnessLogo("custom:lab")).toBeUndefined();
  });
});

describe("initialize", () => {
  it("advertises subagent support to Devin and to custom harnesses that may be Devin", () => {
    const subagents = { "cognition.ai/subagentSupport": true };
    expect(adapterFor(harness("devin")).clientMeta).toEqual(subagents);
    expect(adapterFor({ ...harness("gemini-cli"), id: "custom:lab" }).clientMeta).toEqual(
      subagents,
    );
    for (const id of ["claude-code", "opencode", "gemini-cli"]) {
      expect(adapterFor(harness(id)).clientMeta).toBeUndefined();
    }
  });
});

describe("tool names", () => {
  it("strips the prefix each harness mints, and either where it's unrecorded", () => {
    expect(adapterFor(harness("claude-code")).toolNamePrefixes).toEqual(["mcp__notefig__"]);
    expect(adapterFor(harness("opencode")).toolNamePrefixes).toEqual(["notefig_"]);
    for (const id of ["devin", "gemini-cli"]) {
      expect(adapterFor(harness(id)).toolNamePrefixes).toEqual(["mcp__notefig__", "notefig_"]);
    }
    expect(
      adapterFor({ ...harness("claude-code"), id: "custom:lab" }).toolNamePrefixes,
    ).toEqual(["mcp__notefig__", "notefig_"]);
  });

  it("reads Devin's tool from its _meta, its own and a custom harness's alike", () => {
    const call = {
      title: "Calling widget_respond from notefig",
      _meta: { "cognition.ai/toolName": "mcp__notefig__widget_respond" },
    };
    for (const definition of [harness("devin"), { ...harness("claude-code"), id: "custom:lab" }]) {
      expect(toolCallTitle(adapterFor(definition), call)).toBe("widget_respond");
    }
    // Untagged, the title stands, its prefix stripped.
    expect(toolCallTitle(adapterFor(harness("devin")), { title: "mcp__notefig__author_blob" })).toBe(
      "author_blob",
    );
    expect(toolCallTitle(adapterFor(harness("claude-code")), call)).toBe(
      "Calling widget_respond from notefig",
    );
    expect(toolCallTitle(adapterFor(harness("devin")), {})).toBeUndefined();
  });

  it("keeps Devin's name for the app's tool through its past-tense retitle", () => {
    const devin = adapterFor(harness("devin"));
    // Once the call has run, the tool is named only as the one the model asked for.
    const retitle = {
      title: "Called widget_respond from notefig",
      _meta: { "cognition.ai/inferenceToolName": "mcp__notefig__widget_respond" },
    };
    expect(toolCallTitle(devin, retitle)).toBe("widget_respond");
    // A generic inference name (Devin, September) or another server's tool
    // leaves the title as Devin wrote it.
    expect(
      toolCallTitle(devin, {
        title: "Calling notefig_marker from notefig",
        _meta: { "cognition.ai/inferenceToolName": "mcp_call_tool" },
      }),
    ).toBe("Calling notefig_marker from notefig");
    expect(
      toolCallTitle(devin, {
        title: "Calling create_issue from github",
        _meta: { "cognition.ai/toolName": "mcp__github__create_issue" },
      }),
    ).toBe("Calling create_issue from github");
  });
});

describe("sign-in errors", () => {
  it("reads claude-agent-acp's error as a sign-in for every harness, nothing else", () => {
    for (const built of BUILT_IN_HARNESSES) {
      const adapter = adapterFor(built);
      expect(needsSignIn(adapter, "Authentication required")).toBe(true);
      expect(needsSignIn(adapter, "Internal error")).toBe(false);
    }
  });

  it("reads Claude Code's own /login text as a sign-in (MET-304)", () => {
    const claude = adapterFor(harness("claude-code"));
    expect(
      needsSignIn(
        claude,
        "Internal error: Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile",
      ),
    ).toBe(true);
    expect(needsSignIn(claude, "Not logged in · Please run /login")).toBe(true);
    expect(needsSignIn(claude, "Internal error: rate limited")).toBe(false);
  });

  it("asks a harness that words it differently", () => {
    const adapter = { isAuthError: (message: string) => message === "please log in" };
    expect(needsSignIn(adapter, "please log in")).toBe(true);
    expect(needsSignIn(adapter, "Authentication required")).toBe(false);
  });
});

describe("catalog discovery", () => {
  const found: HarnessCatalog = {
    configOptions: null,
    commands: [{ name: "review", description: "Review" }],
  };
  const io = (
    shell: { stdout: string; exitCode: number } | null = null,
  ): CatalogProbeIo & { ran: string[][]; probed: number } => {
    const record = {
      ran: [] as string[][],
      probed: 0,
      async runHarness(args: string[]) {
        record.ran.push(args);
        return shell;
      },
      async probeSession() {
        record.probed++;
        return found;
      },
    };
    return record;
  };

  it.each(["claude-code", "devin", "gemini-cli"])(
    "%s opens a throwaway session",
    async (id) => {
      const probe = io();
      expect(await adapterFor(harness(id)).discoverCatalog!(probe)).toBe(found);
      expect(probe.probed).toBe(1);
      expect(probe.ran).toEqual([]);
    },
  );

  it("OpenCode lists its models and opens no session (it can't delete one)", async () => {
    const probe = io({
      stdout: "Some banner\nanthropic/claude-sonnet-4-5\nopenai/gpt-5.1-codex\n\n",
      exitCode: 0,
    });
    const catalog = await adapterFor(harness("opencode")).discoverCatalog!(probe);

    expect(probe.ran).toEqual([["models"]]);
    expect(probe.probed).toBe(0);
    expect(catalog).toEqual({
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "anthropic/claude-sonnet-4-5",
          options: [
            { value: "anthropic/claude-sonnet-4-5", name: "anthropic/claude-sonnet-4-5" },
            { value: "openai/gpt-5.1-codex", name: "openai/gpt-5.1-codex" },
          ],
        },
      ],
      commands: null,
    });
  });

  it("OpenCode finds nothing when the listing fails or lists no model", async () => {
    const opencode = adapterFor(harness("opencode"));
    expect(await opencode.discoverCatalog!(io(null))).toBeNull();
    expect(
      await opencode.discoverCatalog!(io({ stdout: "error", exitCode: 1 })),
    ).toBeNull();
    expect(
      await opencode.discoverCatalog!(io({ stdout: "no models\n", exitCode: 0 })),
    ).toBeNull();
  });

  it("a custom harness has no probe: only its sessions tell", () => {
    const custom: HarnessDefinition = {
      ...harness("claude-code"),
      id: "custom:lab",
      mcpRegistration: "session-new",
    };
    expect(adapterFor(custom).discoverCatalog).toBeUndefined();
  });
});

describe("placeCommands", () => {
  const blocks = (): ContentBlock[] => [
    { type: "text", text: "> quote\n\nfix it" },
    { type: "resource_link", uri: "file:///ws/notes.md", name: "notes.md" },
  ];
  const claude = BUILT_IN_HARNESSES.find((harness) => harness.id === "claude-code")!;
  const opencode = BUILT_IN_HARNESSES.find((harness) => harness.id === "opencode")!;
  const { adapterFor } = createHarnessAdapters({ harnesses: { configured: () => [] } });

  it("leaves a prompt with no command as it was", () => {
    expect(placeCommands(adapterFor(claude), blocks())).toEqual(blocks());
  });

  it("puts Claude's command in a block of its own, last", () => {
    expect(placeCommands(adapterFor(claude), blocks(), [{ name: "review" }])).toEqual([
      ...blocks(),
      { type: "text", text: "/review" },
    ]);
  });

  it("starts the first text block with it elsewhere", () => {
    expect(placeCommands(adapterFor(opencode), blocks(), [{ name: "review" }])[0]).toEqual({
      type: "text",
      text: "/review > quote\n\nfix it",
    });
  });

  it("sends a command alone as just its name", () => {
    expect(
      placeCommands(adapterFor(opencode), [{ type: "text", text: "" }], [{ name: "compact" }]),
    ).toEqual([{ type: "text", text: "/compact" }]);
  });

  it("asks for any further command in words", () => {
    const placed = placeCommands(adapterFor(claude), blocks(), [
      { name: "review" },
      { name: "deploy" },
    ]);
    expect(placed[0]).toEqual({
      type: "text",
      text: "> quote\n\nfix it\n\nAlso use the `deploy` skill.",
    });
    expect(placed[placed.length - 1]).toEqual({ type: "text", text: "/review" });
  });
});

describe("claude-code's writes in a sync workspace", () => {
  it("asks before every Edit and Write only where sync gates writes", async () => {
    const gated = await invoke("claude-code", { gateWrites: true });
    expect(gated.prep.sessionParams).toEqual({
      _meta: { claudeCode: { options: { settings: { permissions: { ask: ["Edit", "Write"] } } } } },
    });
    expect((await invoke("claude-code")).prep.sessionParams).toEqual({});
  });

  it("names the text an Edit or a Write would leave", () => {
    const adapter = adapterFor(harness("claude-code"));
    expect(adapter.pendingWrite!({ file_path: "/ws/a.md", content: "new" })?.text("old")).toBe("new");
    const edit = adapter.pendingWrite!({ file_path: "/ws/a.md", old_string: "b", new_string: "$&c" });
    expect(edit).toMatchObject({ path: "/ws/a.md" });
    expect(edit!.text("abdb")).toBe("a$&cdb");
    const all = adapter.pendingWrite!({ file_path: "/ws/a.md", old_string: "b", new_string: "x", replace_all: true });
    expect(all!.text("abdb")).toBe("axdx");
    expect(adapter.pendingWrite!({ command: "ls" })).toBeNull();
  });
});
