/**
 * An agent widget is an interaction widget: gone from the document, it
 * leaves its round as a prompt widget does (`prompts.removed`), and back
 * (an undo) it is on it again — by its id, through the same plugin.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { NodeIndex } from "../../node-index";
import { inertPromptWidgets } from "../../prompt/widgets-service";
import { widgetRendererNodes } from "../../registry";
import { agentWidgetNodeName } from "../node";

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

const PROPOSAL = {
  type: agentWidgetNodeName("proposal"),
  attrs: {
    kind: "proposal",
    blobId: "w_1",
    taskId: "task_1",
    data: { title: "New Linear ticket", fields: [{ label: "Title", value: "Agent widgets" }] },
  },
  content: [{ type: "promptDraft" }],
};

/** An editor holding one proposal between two lines, its service spied on. */
function withProposal() {
  const prompts = { ...inertPromptWidgets(), removed: vi.fn(), returned: vi.fn() };
  editor = new Editor({
    extensions: [StarterKit, NodeIndex, ...widgetRendererNodes({ filePath: "/ws/a.md", basePath: "/ws", prompts })],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "before" }] },
        PROPOSAL,
        { type: "paragraph", content: [{ type: "text", text: "after" }] },
      ],
    },
  });
  const pos = editor.state.doc.firstChild!.nodeSize;
  const size = editor.state.doc.nodeAt(pos)!.nodeSize;
  const remove = () => editor!.commands.deleteRange({ from: pos, to: pos + size });
  return { prompts, remove };
}

describe("an agent widget leaving the document", () => {
  it("leaves its round, by its id, and is on it again once back (an undo)", () => {
    const { prompts, remove } = withProposal();
    remove();
    expect(prompts.removed.mock.calls).toEqual([["w_1"]]);
    editor!.commands.undo();
    expect(prompts.returned.mock.calls).toEqual([["w_1"]]);
  });

  it("holds a draft: the reply typed into it is document text, not the file's", () => {
    withProposal();
    const node = editor!.state.doc.child(1);
    expect(node.firstChild?.type.name).toBe("promptDraft");
  });
});
