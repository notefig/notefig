import { describe, expect, it } from "vitest";
import {
  isAgentWidgetData,
  mintAgentWidgetId,
  parseAgentWidgetData,
  serializeAgentWidget,
  stripAgentWidgets,
} from "../marker-codec";
import { agentWidgetAttrs, agentWidgetComment } from "../node";

const MARKER = {
  kind: "proposal",
  id: "w_1a2b",
  taskId: "task_9f8e",
  turnId: null,
  data: { title: "New ticket", fields: [{ label: "Body", value: "a --> b <c>" }] },
  state: null,
};

/** A comment's inner text, as the DOM hands it over. */
const inner = (comment: string) => comment.slice(4, -3);

describe("agent widget comment", () => {
  it("round-trips, with state beside the data", () => {
    const comment = serializeAgentWidget({ ...MARKER, state: { decision: "accepted" } })!;
    expect(comment.startsWith('<!-- notefig:widget kind="proposal" id="w_1a2b" task="task_9f8e"\n{')).toBe(true);
    expect(parseAgentWidgetData(inner(comment))).toEqual({ ...MARKER, state: { decision: "accepted" } });
  });

  it("carries the turn the reply started, once there is one", () => {
    const comment = serializeAgentWidget({ ...MARKER, turnId: "turn_7c" })!;
    expect(comment.startsWith('<!-- notefig:widget kind="proposal" id="w_1a2b" task="task_9f8e" turn="turn_7c"\n{')).toBe(true);
    expect(parseAgentWidgetData(inner(comment))?.turnId).toBe("turn_7c");
    expect(serializeAgentWidget({ ...MARKER, turnId: "turn 7" })).toBeNull();
  });

  it("never lets a value end the comment", () => {
    const comment = serializeAgentWidget(MARKER)!;
    expect(comment.indexOf("-->")).toBe(comment.length - 3);
    expect(parseAgentWidgetData(inner(comment))?.data).toEqual(MARKER.data);
  });

  it("refuses ids and kinds that aren't ours to write", () => {
    expect(serializeAgentWidget({ ...MARKER, id: 'x" onload="' })).toBeNull();
    expect(serializeAgentWidget({ ...MARKER, kind: "Proposal" })).toBeNull();
  });

  it("knows its comments, readable or not", () => {
    const broken = ' notefig:widget kind="proposal" id="w_1" task="task_1"\n{ not json\n';
    expect(isAgentWidgetData(broken)).toBe(true);
    expect(parseAgentWidgetData(broken)).toBeNull();
    expect(isAgentWidgetData(' notefig:prompt id="blob_1" task="task_1" ')).toBe(false);
  });

  it("strips every widget from a file", () => {
    const file = `# A\n\n${serializeAgentWidget(MARKER)}\n\nB\n`;
    expect(stripAgentWidgets(file)).toBe("# A\n\n\n\nB\n");
  });

  it("mints ids in the closed charset", () => {
    expect(mintAgentWidgetId()).toMatch(/^w_[a-z0-9]+$/);
  });
});

describe("agent widget node attrs", () => {
  it("write an untouched widget back as it was read", () => {
    const source = ' notefig:widget kind="proposal" id="w_1" task="task_1"\n{"title":"T","fields":[]}\n';
    expect(agentWidgetComment(agentWidgetAttrs(source))).toBe(`<!--${source}-->`);
  });

  it("keep a body they can't read, so a save doesn't lose it", () => {
    const source = ' notefig:widget kind="proposal" id="w_1" task="task_1"\n{ not json\n';
    const attrs = agentWidgetAttrs(source);
    expect(attrs.data).toBeNull();
    expect(agentWidgetComment(attrs)).toBe(`<!--${source}-->`);
  });

  it("write a changed widget from its parts", () => {
    const attrs = { ...agentWidgetAttrs(inner(serializeAgentWidget(MARKER)!)), state: { values: [] }, source: null };
    expect(agentWidgetComment(attrs)).toBe(serializeAgentWidget({ ...MARKER, state: { values: [] } }));
  });
});
