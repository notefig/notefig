import { describe, expect, it, vi } from "vitest";
import { EditorView } from "@tiptap/pm/view";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { promptRemovalsPlugin, restoreKeptWidgetsTr } from "../interactions";
import { PROMPT_NODE_NAME } from "../node";
import { nodeIndexPlugin } from "../../node-index";
import type { PromptWidgetsApi } from "../widgets-service";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*", toDOM: () => ["p", 0] },
    promptDraft: { content: "text*", toDOM: () => ["div", 0] },
    [PROMPT_NODE_NAME]: {
      group: "block interactionWidget",
      content: "promptDraft",
      attrs: { blobId: { default: null }, summoned: { default: false } },
      toDOM: () => ["section", 0],
    },
    text: {},
  },
});

/** Every widget's turn is running: none may be removed. */
const running = { get: () => ({ state: { name: "working", turn: "running" } }) } as unknown as PromptWidgetsApi;

const { paragraph, promptDraft } = schema.nodes;
const widget = schema.nodes[PROMPT_NODE_NAME].create({ blobId: "blob_1" }, promptDraft.create(null, schema.text("draft")));
const state = EditorState.create({
  doc: schema.nodes.doc.create(null, [
    paragraph.create(null, schema.text("before")),
    widget,
    paragraph.create(null, schema.text("after")),
  ]),
  plugins: [nodeIndexPlugin(new Set([PROMPT_NODE_NAME]))],
});
const widgetPos = state.doc.firstChild!.nodeSize;

const restore = (tr: ReturnType<EditorState["tr"]["delete"]>) =>
  restoreKeptWidgetsTr([tr], state, state.apply(tr), running);

describe("restoreKeptWidgetsTr", () => {
  it("leaves typing alone, in the text and in a draft", () => {
    expect(restore(state.tr.insertText("x", 3))).toBeNull();
    expect(restore(state.tr.delete(2, 3))).toBeNull();
    expect(restore(state.tr.delete(widgetPos + 3, widgetPos + 4))).toBeNull();
  });

  it("puts back a widget a range delete took", () => {
    const tr = state.tr.delete(2, state.doc.content.size - 2);
    const restored = restore(tr);
    expect(restored).not.toBeNull();
    let widgets = 0;
    restored!.doc.descendants((node) => {
      if (node.type.name === PROMPT_NODE_NAME) widgets++;
    });
    expect(widgets).toBe(1);
  });

  it("puts back a widget deleted on its own", () => {
    expect(restore(state.tr.delete(widgetPos, widgetPos + widget.nodeSize))).not.toBeNull();
  });
});

describe("promptRemovalsPlugin", () => {
  /** The document in a view, and what the plugin reports removed. */
  function view() {
    const removed = vi.fn();
    const returned = vi.fn();
    const editor = new EditorView(document.createElement("div"), {
      state: state.reconfigure({
        plugins: [...state.plugins, promptRemovalsPlugin({ removed, returned })],
      }),
    });
    return { editor, removed, returned, dispatch: (tr: (s: EditorState) => ReturnType<EditorState["tr"]["delete"]>) => editor.dispatch(tr(editor.state)) };
  }

  it("says nothing for typing, in the text and in a draft", () => {
    const { removed, dispatch } = view();
    dispatch((s) => s.tr.insertText("x", 3));
    dispatch((s) => s.tr.delete(widgetPos + 3, widgetPos + 4));
    expect(removed).not.toHaveBeenCalled();
  });

  it("reports a widget deleted on its own, or by a range delete", () => {
    const one = view();
    one.dispatch((s) => s.tr.delete(widgetPos, widgetPos + widget.nodeSize));
    expect(one.removed.mock.calls).toEqual([["blob_1"]]);
    const range = view();
    range.dispatch((s) => s.tr.delete(2, s.doc.content.size - 2));
    expect(range.removed.mock.calls).toEqual([["blob_1"]]);
  });

  it("says nothing for a rewrite that keeps the widget", () => {
    const { removed, dispatch } = view();
    dispatch((s) => s.tr.replaceWith(0, s.doc.content.size, state.doc.content));
    expect(removed).not.toHaveBeenCalled();
  });

  it("reports a deleted widget back once it returns (an undo), and gone again after", () => {
    const { removed, returned, dispatch } = view();
    dispatch((s) => s.tr.delete(widgetPos, widgetPos + widget.nodeSize));
    dispatch((s) => s.tr.insertText("x", 3));
    expect(returned).not.toHaveBeenCalled();
    dispatch((s) => s.tr.insert(widgetPos, widget));
    expect(returned.mock.calls).toEqual([["blob_1"]]);
    dispatch((s) => s.tr.insertText("y", 3));
    expect(returned).toHaveBeenCalledTimes(1);
    dispatch((s) => {
      let at = -1;
      s.doc.descendants((node, pos) => {
        if (node.type.name === PROMPT_NODE_NAME) at = pos;
      });
      return s.tr.delete(at, at + widget.nodeSize);
    });
    expect(removed.mock.calls).toEqual([["blob_1"], ["blob_1"]]);
  });
});
