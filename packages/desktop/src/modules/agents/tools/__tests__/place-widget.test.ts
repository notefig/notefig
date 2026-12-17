/**
 * The one placing tool (MET-322): it validates the kind's data, writes the
 * widget's comment into the document the way a harness write goes (sync's
 * claim, then an adopting write), and lists every kind for the agent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Editor } from "@tiptap/core";
import { AGENT_WIDGET_KINDS } from "@notefig/widgets/agent-widget/kinds/definitions";
import { editorExtensions } from "@/components/editor/tiptap-editor-kit";
import { insertBlock, placeWidget } from "../place-widget";

const files = new Map<string, string>();
const documents = {
  read: vi.fn(async (path: string) => {
    const text = files.get(path);
    if (text === undefined) throw new Error(`no such file: ${path}`);
    return text;
  }),
  write: vi.fn(async (path: string, content: string) => {
    files.set(path, content);
    return "written";
  }),
  hasUnsavedEdits: vi.fn(() => false),
  whenWritesSettled: vi.fn(async () => {}),
};
const sync = { claimWrite: vi.fn(async (): Promise<string | null> => null) };
const editors = { markdownEditor: vi.fn((): Editor | undefined => undefined) };
const ctx = {
  workspacePath: "/ws",
  taskId: "task_9f8e",
  agents: {} as never,
  services: { documents, sync, editors } as never,
};

const DATA = {
  title: "New Linear ticket",
  summary: "Accepting creates it in MET.",
  action: "Create ticket",
  fields: [
    { label: "Title", value: "Agent widgets" },
    { label: "Priority", type: "scale", steps: ["Low", "High"], value: "Low" },
  ],
};

const parse = (input: unknown) => placeWidget.input.safeParse(input);

beforeEach(() => {
  files.clear();
  vi.clearAllMocks();
  editors.markdownEditor.mockReturnValue(undefined);
});

describe("place_widget input", () => {
  it("takes a kind's data", () => {
    expect(parse({ path: "plan.md", kind: "proposal", data: DATA }).success).toBe(true);
  });

  it("refuses data its kind doesn't take, saying where", () => {
    const result = parse({
      path: "plan.md",
      kind: "proposal",
      data: { ...DATA, fields: [{ label: "Priority", type: "scale", steps: ["Low"], value: "Mid" }] },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.path[0] === "data")).toBe(true);
  });

  it("refuses a kind there isn't", () => {
    expect(parse({ path: "plan.md", kind: "chart", data: DATA }).success).toBe(false);
  });

  it("lists every kind in its description", () => {
    for (const kind of AGENT_WIDGET_KINDS) {
      expect(placeWidget.description).toContain(`"${kind.kind}"`);
    }
  });
});

describe("place_widget", () => {
  it("writes the widget after the block holding the line it names, bound to the session", async () => {
    files.set("/ws/plan.md", "# Plan\n\nFirst line\nsame paragraph\n\nLater\n");
    const result = await placeWidget.execute(ctx, {
      path: "plan.md",
      kind: "proposal",
      data: DATA,
      after: "First line",
    });
    expect(result.ok).toBe(true);
    const id = result.ok ? result.value.id : "";
    const written = files.get("/ws/plan.md")!;
    expect(written).toMatch(
      new RegExp(`^# Plan\\n\\nFirst line\\nsame paragraph\\n\\n<!-- notefig:widget kind="proposal" id="${id}" task="task_9f8e"\\n\\{`),
    );
    expect(written.endsWith("-->\n\nLater\n")).toBe(true);
    expect(sync.claimWrite).toHaveBeenCalledWith("/ws/plan.md", expect.any(Function));
    expect(documents.write).toHaveBeenCalledWith("/ws/plan.md", written, { source: "agent" });
  });

  it("refuses a line the document doesn't have, writing nothing", async () => {
    files.set("/ws/plan.md", "# Plan\n");
    const result = await placeWidget.execute(ctx, {
      path: "plan.md",
      kind: "proposal",
      data: DATA,
      after: "Nowhere",
    });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("no line of plan.md") });
    expect(documents.write).not.toHaveBeenCalled();
  });

  it("refuses what sync's claims refuse", async () => {
    files.set("/ws/plan.md", "# Plan\n");
    sync.claimWrite.mockResolvedValueOnce("someone else is editing this");
    const result = await placeWidget.execute(ctx, { path: "plan.md", kind: "proposal", data: DATA });
    expect(result).toEqual({ ok: false, error: "someone else is editing this" });
    expect(documents.write).not.toHaveBeenCalled();
  });

  it("refuses a path outside the workspace, and a file that isn't markdown", async () => {
    expect((await placeWidget.execute(ctx, { path: "../x.md", kind: "proposal", data: DATA })).ok).toBe(false);
    expect((await placeWidget.execute(ctx, { path: "x.ts", kind: "proposal", data: DATA })).ok).toBe(false);
  });

  it("lets an unsaved edit land before reading the file", async () => {
    files.set("/ws/plan.md", "# Plan\n");
    documents.hasUnsavedEdits.mockReturnValueOnce(true);
    await placeWidget.execute(ctx, { path: "plan.md", kind: "proposal", data: DATA });
    expect(documents.whenWritesSettled.mock.invocationCallOrder[0]).toBeLessThan(
      documents.read.mock.invocationCallOrder[0],
    );
  });
});

describe("place_widget into an open document", () => {
  it("goes in as an edit of its editor, after the block holding the line, not as a file write", async () => {
    const editor = new Editor({
      extensions: editorExtensions,
      content: "# Plan\n\nFirst **line**\n\n- an item\n\nLater\n",
    });
    editors.markdownEditor.mockReturnValue(editor);
    const result = await placeWidget.execute(ctx, {
      path: "plan.md",
      kind: "proposal",
      data: DATA,
      after: "- an item",
    });
    expect(result.ok).toBe(true);
    const names: string[] = [];
    editor.state.doc.forEach((node) => names.push(node.type.name));
    expect(names).toEqual(["heading", "paragraph", "bulletList", "agentWidgetProposal", "paragraph"]);
    const widget = editor.state.doc.child(3);
    expect(widget.attrs).toMatchObject({ kind: "proposal", taskId: "task_9f8e", widgetId: result.ok ? result.value.id : "" });
    expect(documents.write).not.toHaveBeenCalled();
    expect(sync.claimWrite).toHaveBeenCalled();

    // Markdown's own formatting doesn't stop a line matching.
    const again = await placeWidget.execute(ctx, { path: "plan.md", kind: "proposal", data: DATA, after: "First **line**" });
    expect(again.ok).toBe(true);
    expect(editor.state.doc.child(2).type.name).toBe("agentWidgetProposal");
    expect((await placeWidget.execute(ctx, { path: "plan.md", kind: "proposal", data: DATA, after: "Nowhere" })).ok).toBe(false);
    editor.destroy();
  });
  it("goes where the line is once its claim is granted, after the user typed above it meanwhile", async () => {
    const editor = new Editor({ extensions: editorExtensions, content: "# Plan\n\nFirst\n\nLater\n" });
    editors.markdownEditor.mockReturnValue(editor);
    sync.claimWrite.mockImplementationOnce(async () => {
      editor.commands.insertContentAt(0, "<p>Typed while the claim was out</p>");
      return null;
    });
    const result = await placeWidget.execute(ctx, { path: "plan.md", kind: "proposal", data: DATA, after: "First" });
    expect(result.ok).toBe(true);
    const names: string[] = [];
    editor.state.doc.forEach((node) => names.push(`${node.type.name}:${node.textContent}`));
    expect(names).toEqual(["paragraph:Typed while the claim was out", "heading:Plan", "paragraph:First", "agentWidgetProposal:", "paragraph:Later"]);
    editor.destroy();
  });
});

describe("insertBlock", () => {
  it("places at the end with a blank line before", () => {
    expect(insertBlock("# A\n", "B")).toBe("# A\n\nB\n");
    expect(insertBlock("", "B")).toBe("B\n");
  });

  it("finds a line as the open editor does, its markdown taken off", () => {
    expect(insertBlock("# Plans\n\nC\n", "B", "Plans")).toBe("# Plans\n\nB\n\nC\n");
  });

  it("keeps the file's line endings", () => {
    expect(insertBlock("# A\r\n\r\nC\r\n", "B", "# A")).toBe("# A\r\n\r\nB\r\n\r\nC\r\n");
  });
});
