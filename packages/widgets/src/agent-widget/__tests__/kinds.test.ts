import { describe, expect, it } from "vitest";
import { AGENT_WIDGETS } from "../kinds";
import { AGENT_WIDGET_KINDS } from "../kinds/definitions";

describe("the agent widget kinds", () => {
  it("lists the same kinds for the editor and for the placing tool", () => {
    expect(AGENT_WIDGETS.map((widget) => widget.kind)).toEqual(AGENT_WIDGET_KINDS);
  });
});
