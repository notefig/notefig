import { describe, it, expect } from "vitest";
import { testKv } from "@/testing/test-kv";
import { workspaceKey } from "@/utils/path";
import { PROJECT_APPROVAL_NAMESPACE, approvesOnItsOwn } from "../agent-permissions";

describe("what agent permission requests are granted without asking", () => {
  it("a session told to, or any session in a project that approves; nothing else", () => {
    const kv = testKv();
    expect(approvesOnItsOwn(kv, { workspacePath: "/ws" })).toBe(false);
    expect(approvesOnItsOwn(kv, { workspacePath: "/ws", autoApprove: true })).toBe(true);
    expect(approvesOnItsOwn(kv, undefined)).toBe(false);

    kv.collection(PROJECT_APPROVAL_NAMESPACE).insert({ key: workspaceKey("/ws"), value: true });
    expect(approvesOnItsOwn(kv, { workspacePath: "/ws/" })).toBe(true);
    expect(approvesOnItsOwn(kv, { workspacePath: "/other" })).toBe(false);
  });
});
