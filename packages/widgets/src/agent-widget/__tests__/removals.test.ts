import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { NodeIndex } from "../../node-index";
import { inertPromptWidgets } from "../../prompt/widgets-service";
import { createUnknownAgentWidget } from "../create-agent-widget";
import { UNKNOWN_AGENT_WIDGET } from "../node";

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

/** An editor holding one agent widget, its round announcements spied on. */
function withWidget(turnId: string | null) {
  const prompts = { ...inertPromptWidgets(), roundLeft: vi.fn(), roundReturned: vi.fn() };
  editor = new Editor({
    extensions: [
      StarterKit,
      NodeIndex,
      createUnknownAgentWidget().view.configure({ filePath: "a.md", basePath: "/ws", prompts }),
    ],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "before" }] },
        { type: UNKNOWN_AGENT_WIDGET, attrs: { kind: "chart", widgetId: "w_1", taskId: "task_1", turnId } },
        { type: "paragraph", content: [{ type: "text", text: "after" }] },
      ],
    },
  });
  const pos = editor.state.doc.firstChild!.nodeSize;
  const remove = () => editor!.commands.deleteRange({ from: pos, to: pos + 1 });
  return { prompts, remove };
}

describe("an agent widget leaving the document", () => {
  it("leaves the round its reply started, and is on it again once back (an undo)", () => {
    const { prompts, remove } = withWidget("trn_1");
    remove();
    expect(prompts.roundLeft.mock.calls).toEqual([[{ blobId: "w_1", turnId: "trn_1", taskId: "task_1" }]]);
    editor!.commands.undo();
    expect(prompts.roundReturned.mock.calls).toEqual([[{ blobId: "w_1", turnId: "trn_1", taskId: "task_1" }]]);
  });

  it("says nothing for one never acted on", () => {
    const { prompts, remove } = withWidget(null);
    remove();
    expect(prompts.roundLeft).not.toHaveBeenCalled();
  });

  it("leaves a copy's round when the copy goes, though the original stays", () => {
    const { prompts } = withWidget("trn_1");
    const copy = { type: UNKNOWN_AGENT_WIDGET, attrs: { kind: "chart", widgetId: "w_1", taskId: "task_1", turnId: "trn_2" } };
    const end = editor!.state.doc.content.size;
    editor!.commands.insertContentAt(end, copy);
    let at = -1;
    editor!.state.doc.forEach((node, pos) => {
      if (node.attrs.turnId === "trn_2") at = pos;
    });
    expect(at).toBeGreaterThan(0);
    editor!.commands.deleteRange({ from: at, to: at + 1 });
    expect(prompts.roundLeft.mock.calls).toEqual([[{ blobId: "w_1", turnId: "trn_2", taskId: "task_1" }]]);
  });
});
