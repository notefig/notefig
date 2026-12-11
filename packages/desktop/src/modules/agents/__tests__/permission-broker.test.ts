import { describe, it, expect, beforeEach } from "vitest";
import { PermissionBroker } from "../permission-broker";
import type { AgentStore } from "../agent-collections";
import { testAgentStore } from "@/testing/test-agents";
import type { RequestPermissionRequest } from "@notefig/shared/agent";

function req(title: string): RequestPermissionRequest {
  return {
    sessionId: "sess_test",
    toolCall: { toolCallId: "c1", title },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  } as RequestPermissionRequest;
}

let requests: AgentStore["permissionRequests"];

function rowsFor(taskId: string) {
  return requests.toArray
    .filter((r) => r.taskId === taskId)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

beforeEach(() => {
  requests = testAgentStore().permissionRequests;
});

describe("PermissionBroker", () => {
  it("publishes a pending row and resolves the awaited promise on answer", async () => {
    const broker = new PermissionBroker("task_1", requests);
    const pending = broker.request(req("one"));

    const head = rowsFor("task_1")[0];
    expect(head.status).toBe("pending");
    expect(head.title).toBe("one");

    broker.respond(head.id, {
      outcome: { outcome: "selected", optionId: "allow" },
    });
    await expect(pending).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    // Row is no longer pending, so the UI query drops it.
    expect(requests.get(head.id)?.status).toBe("granted");
  });

  it("queues multiple requests, exposed in order via the collection", () => {
    const broker = new PermissionBroker("task_2", requests);
    broker.request(req("one"));
    broker.request(req("two"));
    const rows = rowsFor("task_2");
    expect(rows).toHaveLength(2);
    expect(rows[0].title).toBe("one");
    expect(rows[1].title).toBe("two");
  });

  it("grantAll grants each pending request that offers an allow option", async () => {
    const broker = new PermissionBroker("task_4", requests);
    const once = broker.request({
      ...req("once"),
      options: [
        { optionId: "always", name: "Always", kind: "allow_always" },
        { optionId: "allow", name: "Allow", kind: "allow_once" },
      ],
    });
    const always = broker.request({
      ...req("always"),
      options: [{ optionId: "always", name: "Always", kind: "allow_always" }],
    });
    broker.request({
      ...req("reject only"),
      options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
    });
    broker.request(req("the app's own tool"), { consent: true });
    broker.grantAll();
    await expect(once).resolves.toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    await expect(always).resolves.toEqual({ outcome: { outcome: "selected", optionId: "always" } });
    // One it can't grant, or the app's own consent gate, still waits on the user.
    expect(rowsFor("task_4").map((r) => [r.status, r.consent])).toEqual([
      ["granted", undefined],
      ["granted", undefined],
      ["pending", undefined],
      ["pending", true],
    ]);
  });

  it("cancelAll resolves every pending request as cancelled", async () => {
    const broker = new PermissionBroker("task_3", requests);
    const a = broker.request(req("a"));
    const b = broker.request(req("b"));
    broker.cancelAll();
    await expect(a).resolves.toEqual({ outcome: { outcome: "cancelled" } });
    await expect(b).resolves.toEqual({ outcome: { outcome: "cancelled" } });
    expect(rowsFor("task_3").every((r) => r.status === "cancelled")).toBe(true);
  });

  it("ignores responses to unknown ids", () => {
    const broker = new PermissionBroker("task_4", requests);
    expect(() =>
      broker.respond("task_4_perm_999", {
        outcome: { outcome: "selected", optionId: "allow" },
      }),
    ).not.toThrow();
  });

  it("falls back to a generic row title when the tool call has none", () => {
    const broker = new PermissionBroker("task_5", requests);
    const request = req("ignored");
    request.toolCall = { toolCallId: "c2" };
    broker.request(request);
    expect(rowsFor("task_5")[0].title).toBe(
      "The agent is requesting permission",
    );
  });

  it("responding after the row was already dropped still resolves the promise", async () => {
    const broker = new PermissionBroker("task_6", requests);
    const pending = broker.request(req("gone"));
    const row = rowsFor("task_6")[0];
    // UI (or a workspace teardown) removed the row out from under the broker.
    requests.delete(row.id);
    broker.respond(row.id, {
      outcome: { outcome: "selected", optionId: "allow" },
    });
    await expect(pending).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(requests.get(row.id)).toBeUndefined();
  });
});
