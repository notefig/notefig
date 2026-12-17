/**
 * A widget an agent placed (MET-322) through the real markdown pipeline:
 * its comment, body and all, survives file → doc → file byte for byte, in
 * the editor and in the conversion worker's codec alike, and a change the
 * user makes to it is written back into the same comment.
 */
import { describe, it, expect } from "vitest";
import { Editor } from "@tiptap/core";
import { editorExtensions } from "../tiptap-editor-kit";
import { serializeAgentWidget } from "@notefig/widgets";
import { createMarkdownCodec } from "../markdown-codec";

const WIDGET = serializeAgentWidget({
  kind: "proposal",
  id: "w_1a2b",
  taskId: "task_9f8e",
  data: {
    title: "New Linear ticket",
    fields: [
      { label: "Title", value: "Agent widgets" },
      { label: "Body", type: "markdown", value: "One.\n\n- two\n\n<!-- not ours --> -->" },
    ],
  },
  state: null,
})!;

function documentEditor(content: string) {
  return new Editor({ extensions: editorExtensions, content });
}

function markdownOf(editor: Editor): string {
  return (editor.storage as unknown as { markdown: { getMarkdown(): string } }).markdown.getMarkdown();
}

function widgetsOf(editor: Editor): Array<Record<string, unknown>> {
  const found: Array<Record<string, unknown>> = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "agentWidgetProposal") found.push(node.attrs);
  });
  return found;
}

describe("agent widget round trip", () => {
  it("parses the comment into one widget node with its parts", () => {
    const editor = documentEditor(`# Plan\n\n${WIDGET}\n\nAfter\n`);
    expect(widgetsOf(editor)).toEqual([
      expect.objectContaining({
        kind: "proposal",
        widgetId: "w_1a2b",
        taskId: "task_9f8e",
        data: expect.objectContaining({ title: "New Linear ticket" }),
        state: null,
      }),
    ]);
    editor.destroy();
  });

  it("writes an untouched widget back byte for byte", () => {
    const source = `# Plan\n\n${WIDGET}\n\nAfter`;
    const editor = documentEditor(source);
    expect(markdownOf(editor)).toBe(source);
    editor.destroy();
  });

  it("agrees with the worker codec in both directions", () => {
    const source = `Before\n\n${WIDGET}\n\nAfter`;
    const codec = createMarkdownCodec();
    expect(codec.serialize(codec.parse(source))).toBe(source);
  });

  it("writes the user's state into the same comment", () => {
    const editor = documentEditor(`${WIDGET}\n\nAfter\n`);
    let pos = -1;
    editor.state.doc.descendants((node, at) => {
      if (node.type.name === "agentWidgetProposal") pos = at;
    });
    editor.view.dispatch(
      editor.state.tr
        .setNodeAttribute(pos, "state", { decision: "declined" })
        .setNodeAttribute(pos, "source", null),
    );
    const written = markdownOf(editor);
    expect(written).toContain('"decision": "declined"');
    expect(written.match(/notefig:widget/g)).toHaveLength(1);
    expect(written.endsWith("-->\n\nAfter")).toBe(true);
    editor.destroy();
  });

  it("keeps a widget this build can't read as it was", () => {
    const unknown = '<!-- notefig:widget kind="chart" id="w_9" task="task_9"\n{ "series": [1, 2] }\n-->';
    const codec = createMarkdownCodec();
    const source = `Before\n\n${unknown}\n\nAfter`;
    expect(codec.serialize(codec.parse(source))).toBe(source);
  });

  it("gives each kind its own node, and a kind this build doesn't have the fallback, kept whole", () => {
    const unknown = '<!-- notefig:widget kind="chart" id="w_9" task="task_9"\n{ "series": [1, 2] }\n-->';
    const unreadable = '<!-- notefig:widget kind="proposal" id="w_8" task="task_9"\n{ "title": 3 }\n-->';
    const source = `Before\n\n${WIDGET}\n\n${unknown}\n\n${unreadable}\n\nAfter`;
    const editor = documentEditor(source);
    const names: string[] = [];
    editor.state.doc.forEach((node) => names.push(node.type.name));
    expect(names).toEqual(["paragraph", "agentWidgetProposal", "agentWidgetUnknown", "agentWidgetProposal", "paragraph"]);
    expect(markdownOf(editor)).toBe(source);
    editor.destroy();
  });

  // A widget pasted into a list item or a quote: its comment spans lines,
  // and each carries the container's prefix, so the comment closes where it
  // should and nothing after it is swallowed on the next load.
  it.each([
    ["a list item", (widget: object) => ({ type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "item" }] }, widget] }] })],
    ["a quote", (widget: object) => ({ type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "quoted" }] }, widget] })],
  ])("keeps a widget inside %s, and everything after it, through a save and a load", (_where, wrap) => {
    const editor = documentEditor(`${WIDGET}\n\nAfter one\n\nAfter two\n`);
    const widget = editor.state.doc.firstChild!.toJSON();
    editor.commands.setContent({
      type: "doc",
      content: [wrap(widget), { type: "paragraph", content: [{ type: "text", text: "After one" }] }, { type: "paragraph", content: [{ type: "text", text: "After two" }] }],
    });
    const saved = markdownOf(editor);
    const reloaded = documentEditor(saved);
    expect(widgetsOf(reloaded)).toEqual([expect.objectContaining({ widgetId: "w_1a2b", data: widgetsOf(editor)[0].data })]);
    expect(reloaded.getText()).toContain("After two");
    expect(markdownOf(reloaded)).toBe(saved);
    editor.destroy();
    reloaded.destroy();
  });
});
