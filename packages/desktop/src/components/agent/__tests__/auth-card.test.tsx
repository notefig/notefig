import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CoreProvider } from "@notefig/core/react";
import "@/utils/intl";
import type { HarnessDefinition } from "@notefig/shared/agent";
import { createTestCore } from "@/testing/test-core";
import type { ActionResult } from "@/modules/agents/agents";
import type { AgentTaskRow } from "@/modules/agents/agent-collections";
import { AuthCard } from "../auth-card";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const HINT = "Run `claude /login` in a terminal on this machine.";

const task = {
  taskId: "t_1",
  harnessId: "claude-code",
  authRequired: true,
  authMethods: [],
  authHint: HINT,
} as unknown as AgentTaskRow;

/** The card over a core whose agents facade and harnesses are stubs: the
 *  harness as given, `logIn` as the test drives it. */
function render(
  definition: Partial<HarnessDefinition>,
  logIn: () => Promise<ActionResult>,
  controls = false,
) {
  const stubs: Record<string, unknown> = {
    agents: { task: () => ({ logIn, retryAfterAuth: vi.fn() }) },
    harnesses: {
      harness: () => ({ definition: () => ({ label: "Claude Code", ...definition }) }),
    },
  };
  const core = new Proxy(createTestCore(), {
    get: (target, key) =>
      typeof key === "string" && key in stubs ? stubs[key] : Reflect.get(target, key),
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(createElement(CoreProvider, { core, children: createElement(AuthCard, { task, controls }) }));
  });
  return host;
}

const button = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));

describe("AuthCard (MET-304)", () => {
  it("offers a login button for a harness with a login command, and waits on the browser", async () => {
    let finish!: (result: ActionResult) => void;
    const logIn = vi.fn(() => new Promise<ActionResult>((resolve) => (finish = resolve)));
    const host = render({ loginCommand: "claude auth login" }, logIn);
    // The button stands in for the terminal instructions.
    expect(host.textContent).not.toContain(HINT);

    await act(async () => button(host, "Log in to Claude Code")!.click());
    expect(logIn).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Finish signing in in your browser");
    // Known limit, accepted: no sign-in URL and no cancel while it waits. A
    // browser that never opens leaves it to the login's timeout.
    expect([...host.querySelectorAll("button")].every((b) => b.disabled)).toBe(true);
    expect(host.querySelector("a")).toBeNull();
    expect(button(host, "Log in to Claude Code")!.disabled).toBe(true);
    // The sign-in retries by itself: no second retry races it.
    expect(button(host, "I've signed in, retry")!.disabled).toBe(true);

    await act(async () => finish({ ok: true }));
    expect(host.textContent).not.toContain("Finish signing in in your browser");
  });

  // Known limit, accepted: where the login can't run (the web), the chip is
  // still offered; it fails at once and the instructions take its place.
  it("falls back to the terminal instructions when the login can't run or doesn't finish", async () => {
    const host = render({ loginCommand: "claude auth login" }, async () => ({
      ok: false,
      error: "Shell commands are not supported on this adapter.",
    }));
    expect(host.textContent).not.toContain(HINT);
    await act(async () => button(host, "Log in to Claude Code")!.click());
    expect(host.textContent).toContain(HINT);
  });

  it("draws its ways in as choice chips, keyed as the block's choices in the widget", async () => {
    const plain = render({ loginCommand: "claude auth login" }, vi.fn());
    expect(plain.querySelector("[data-block-control]")).toBeNull();
    act(() => root?.unmount());

    let finish!: (result: ActionResult) => void;
    const host = render(
      { loginCommand: "claude auth login" },
      () => new Promise<ActionResult>((resolve) => (finish = resolve)),
      true,
    );
    const keyed = () =>
      [...host.querySelectorAll('[data-block-control="choice"]')].map((b) => b.textContent);
    expect(keyed()).toEqual([
      expect.stringContaining("Log in to Claude Code"),
      expect.stringContaining("signed in"),
    ]);
    // A chip that can't be used has no chord: none while the sign-in runs.
    await act(async () => button(host, "Log in to Claude Code")!.click());
    expect(keyed()).toEqual([]);
    await act(async () => finish({ ok: true }));
  });

  it("shows only the instructions for a harness with no login command", () => {
    const host = render({}, vi.fn());
    expect(button(host, "Log in to")).toBeUndefined();
    expect(host.textContent).toContain(HINT);
  });
});
