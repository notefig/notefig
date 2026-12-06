import { describe, expect, it } from "vitest";
import type { AgentPermissionRequestRow, AgentTaskRow, AgentTurn } from "@notefig/shared/agent";
import { permissionNotifications, sessionNotifications } from "../agent-notifications";

const task: AgentTaskRow = {
  taskId: "task_1",
  workspacePath: "/ws",
  title: "Session",
  status: "idle",
  harnessId: "claude-code",
  createdAt: 1,
  updatedAt: 1,
};

describe("agent notifications", () => {
  it("a session's oldest pending request asks first, by when it was asked", () => {
    const request = (n: number, requestedAt: number): AgentPermissionRequestRow => ({
      id: `task_1_perm_${n}`,
      taskId: "task_1",
      sessionId: "s",
      title: `ask ${n}`,
      status: "pending",
      requestedAt,
      options: [],
    });
    const [head] = permissionNotifications({
      // As strings, _perm_10 sorts before _perm_9.
      requests: [request(10, 20), request(9, 10)],
      tasks: new Map([["task_1", task]]),
      runningTurnOf: () => null,
      documentOfTurn: () => undefined,
    });
    expect(head?.key).toBe("task_1_perm_9");
  });

  it("a widget settling after an unseen chat turn doesn't silence the chat's news", () => {
    const turn = (turnId: string, settledAt: number): AgentTurn => ({
      turnId,
      taskId: "task_1",
      sessionId: "s",
      status: "completed",
      startedAt: settledAt - 1,
      settledAt,
    });
    const [news] = sessionNotifications({
      tasks: [{ ...task, lastSettled: { turnId: "widget", at: 20, status: "completed" } }],
      turns: [turn("chat", 10), turn("widget", 20)],
      isWidgetTurn: (turnId) => turnId === "widget",
      seen: new Map(),
    });
    expect(news).toMatchObject({ urgency: "news", at: 10, detail: { turnId: "chat" } });
  });
});
