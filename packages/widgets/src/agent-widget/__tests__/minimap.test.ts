/**
 * An agent widget on the document minimap (MET-323): the prompt widget's
 * dot, titled as its heading is, which needs the user's answer while the
 * widget waits on them — and no more once they answered or the session
 * ended. The waiting is the node's, read again whenever an edit changes it.
 */
import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { Node as PMNode } from "@tiptap/pm/model";
import { deriveMinimapEntries } from "../../minimap/contract";
import { widgetSchemaNodes } from "../../registry";
import { proposalWidget } from "../kinds/proposal";
import { testPrompts } from "../../testing/test-prompts";

const schema = getSchema([StarterKit, ...widgetSchemaNodes()]);
const DATA = { title: "New Linear ticket", fields: [{ label: "Title", value: "Agent widgets" }] };

function proposal(state: unknown = null, data: unknown = DATA): PMNode {
  return schema.nodes[proposalWidget.name].create(
    { kind: "proposal", blobId: "w_1", taskId: "task_1", data, state },
    schema.nodes.promptDraft.create(),
  );
}

function setup(node: PMNode) {
  const { prompts } = testPrompts();
  const source = proposalWidget.minimap!({ prompts });
  let current = node;
  const observer = source.observe!({ getNode: () => current, getElement: () => null }, () => {});
  return {
    prompts,
    source,
    dot: () => observer.get(),
    edit: (next: PMNode) => {
      current = next;
    },
  };
}

describe("an agent widget's minimap dot", () => {
  it("is titled by the kind, and keyed by whether it waits", () => {
    const { source } = setup(proposal());
    const doc = (node: PMNode) => schema.nodes.doc.create(null, [node]);
    const sources = { [proposalWidget.name]: source };
    expect(deriveMinimapEntries(doc(proposal()), sources)).toMatchObject([
      { title: "New Linear ticket", standing: "waiting" },
    ]);
    expect(deriveMinimapEntries(doc(proposal({ decision: "accepted" })), sources)).toMatchObject([
      { standing: "answered" },
    ]);
  });

  it("has none when the widget can't be read", () => {
    const { source } = setup(proposal());
    expect(source.entry(proposal(null, { title: 3 }))).toBeNull();
  });

  it("needs an answer while it waits, then is a draft's", () => {
    const { dot, edit } = setup(proposal());
    expect(dot()).toMatchObject({ core: "attention", ping: true, label: "Needs your answer" });
    edit(proposal({ decision: "declined" }));
    expect(dot()).toMatchObject({ core: "neutral", ping: false, label: "Draft" });
  });

  it("asks nothing once its session is gone", () => {
    const { dot, prompts } = setup(proposal());
    prompts.setClosed("w_1", true);
    expect(dot()).toMatchObject({ ping: false, label: "Draft" });
  });
});
