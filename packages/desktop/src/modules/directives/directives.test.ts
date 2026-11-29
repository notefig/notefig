import { describe, it, expect, vi } from "vitest";
import { createDirectives, type DirectiveNamespace } from "./directives";

const ctx = { workspacePath: "/ws", taskId: "task_1", harnessId: "claude-code" };

const model: DirectiveNamespace = {
  name: "model",
  candidates: () => [
    { value: "opus", label: "Opus" },
    { value: "sonnet", label: "Sonnet", description: "Fast" },
    { value: "anthropic/haiku", label: "Haiku" },
  ],
  resolve: (values) => ({ config: [{ category: "model", value: values[values.length - 1] }] }),
};

const skill: DirectiveNamespace = {
  name: "skill",
  candidates: () => [{ value: "review", label: "review" }],
  resolve: (values) => ({ commands: values.map((name) => ({ name })) }),
};

function directives() {
  const api = createDirectives();
  api.register(model);
  api.register(skill);
  return api;
}

describe("directives", () => {
  it("takes known directives out of the text and asks for what they mean", () => {
    const api = directives();

    expect(
      api.resolve("@model:opus fix @notes.md then @skill:review it @model:sonnet", ctx),
    ).toEqual({
      text: "fix @notes.md then it",
      extras: {
        config: [{ category: "model", value: "sonnet" }],
        commands: [{ name: "review" }],
      },
    });
  });

  it("leaves tokens that name nothing as text", () => {
    const api = directives();

    expect(api.resolve("use @model:nope and a@model:opus", ctx)).toEqual({
      text: "use @model:nope and a@model:opus",
      extras: {},
    });
  });

  it("keeps the text of a prompt that was only settings, so there is something to send", () => {
    const api = directives();

    expect(api.resolve("@model:opus", ctx)).toEqual({
      text: "@model:opus",
      extras: { config: [{ category: "model", value: "opus" }] },
    });
    expect(api.resolve("@skill:review", ctx).text).toBe("");
  });

  it("reads a leading /command as a slash namespace's value", () => {
    const api = createDirectives();
    api.register(model);
    api.register({ ...skill, slash: true });

    expect(api.resolve("/review the intro", ctx)).toEqual({
      text: "the intro",
      extras: { commands: [{ name: "review" }] },
    });
    expect(api.resolve("/review", ctx)).toEqual({
      text: "",
      extras: { commands: [{ name: "review" }] },
    });
    // Only a command the namespace offers, only at the start, only for a
    // slash namespace.
    expect(api.resolve("/deploy now", ctx).text).toBe("/deploy now");
    expect(api.resolve("then /review", ctx).text).toBe("then /review");
    expect(directives().resolve("/review", ctx).text).toBe("/review");
  });

  it("hands the suggestion each namespace as a source bound to its context, and forgets one unregistered", () => {
    const api = createDirectives();
    const candidates = vi.fn(() => [{ value: "high", label: "High" }]);
    const off = api.register({ name: "effort", candidates, resolve: () => ({}) });

    const [source] = api.sources(ctx);
    expect(source.name).toBe("effort");
    expect(source.candidates()).toEqual([{ value: "high", label: "High" }]);
    expect(candidates).toHaveBeenCalledWith(ctx);
    off();
    expect(api.sources(ctx)).toEqual([]);
  });
});
