import { describe, expect, it } from "vitest";
import { createActionContexts } from "./action-contexts";

const context = (name: string) => ({ name, actions: () => [] });

describe("action contexts", () => {
  it("offers a context under its id until it unregisters", () => {
    const contexts = createActionContexts();
    const notes = context("notes.md");
    const unregister = contexts.register("/ws/notes.md", notes);
    expect(contexts.get("/ws/notes.md")).toBe(notes);
    unregister();
    expect(contexts.get("/ws/notes.md")).toBeUndefined();
  });

  it("keeps a remount's context when the old one unregisters after it", () => {
    const contexts = createActionContexts();
    const unregisterOld = contexts.register("/ws/notes.md", context("old"));
    contexts.register("/ws/notes.md", context("new"));
    unregisterOld();
    expect(contexts.get("/ws/notes.md")?.name).toBe("new");
  });
});
