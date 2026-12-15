import { describe, it, expect } from "vitest";
import type { ToolCallUpdate } from "@notefig/shared/agent";
import { renderPromptToolCall } from "../transcript";

function call(overrides: Partial<ToolCallUpdate>): ToolCallUpdate {
  return { toolCallId: "call_1", title: "widget_respond", ...overrides };
}

const answer = { kind: "answer", markdown: "the answer" };

/** Which tool calls the prompt widget claims in the chat. What the
 *  claimed card looks like is WidgetResponseView's test. */
describe("renderPromptToolCall", () => {
  it("claims a widget_respond call whose input parses", () => {
    expect(renderPromptToolCall(call({ status: "completed", rawInput: answer }))).not.toBeNull();
  });

  it("leaves a call still streaming its input to the transcript", () => {
    expect(renderPromptToolCall(call({ status: "pending", rawInput: { kind: "answer" } }))).toBeNull();
    expect(renderPromptToolCall(call({ status: "pending" }))).toBeNull();
  });

  it("leaves a call that hasn't completed to the transcript, even with its full answer", () => {
    // Recorded harnesses stream the whole input while the call is still
    // pending; a check mark then would claim a delivery that hasn't run.
    expect(renderPromptToolCall(call({ status: "pending", rawInput: answer }))).toBeNull();
    expect(renderPromptToolCall(call({ status: "in_progress", rawInput: answer }))).toBeNull();
    expect(renderPromptToolCall(call({ rawInput: answer }))).toBeNull();
  });

  it("an incomplete answer in a completed call stays the generic line", () => {
    expect(renderPromptToolCall(call({ status: "completed", rawInput: { kind: "answer" } }))).toBeNull();
  });

  it("leaves a failed call to the transcript, so its error shows", () => {
    expect(renderPromptToolCall(call({ status: "failed", rawInput: answer }))).toBeNull();
  });

  it("claims a proposal whose fields arrived stringified, as OpenCode sends them", () => {
    const fields = [{ label: "Title", value: "Agent proposals" }];
    const proposal = { kind: "proposal", title: "New ticket", markdown: "Creates it.", fields };
    expect(
      renderPromptToolCall(
        call({ status: "completed", rawInput: { ...proposal, fields: JSON.stringify(fields) } }),
      ),
    ).not.toBeNull();
  });

  it("leaves other tools to the transcript", () => {
    expect(renderPromptToolCall(call({ title: "author_blob", rawInput: answer }))).toBeNull();
    expect(renderPromptToolCall(call({ title: undefined, rawInput: answer }))).toBeNull();
  });
});
