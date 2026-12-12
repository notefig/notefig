import type { MouseEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { createTitleBarPress } from "./title-bar-press";

function bar() {
  const surface = document.createElement("div");
  const tab = document.createElement("div");
  tab.setAttribute("role", "button");
  const label = document.createElement("span");
  tab.append(label);
  const toggle = document.createElement("button");
  surface.append(tab, toggle);
  const frame = {
    startDragging: vi.fn(async () => {}),
    titleBarDoubleClick: vi.fn(async () => {}),
  };
  return { surface, label, toggle, frame, press: createTitleBarPress(frame) };
}

/** The slice of React's mouse event the handlers read. */
function event(target: Element, detail: number, { x = 100, button = 0, taken = false } = {}) {
  let prevented = taken;
  return {
    target,
    button,
    detail,
    clientX: x,
    clientY: 20,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault: () => {
      prevented = true;
    },
  } as unknown as MouseEvent<Element>;
}

describe("title bar press", () => {
  it("drags on a press on the bar itself, and takes the press", () => {
    const { surface, frame, press } = bar();
    const down = event(surface, 1);
    press.onMouseDown(down);
    expect(frame.startDragging).toHaveBeenCalledTimes(1);
    expect(down.defaultPrevented).toBe(true);
  });

  it("leaves presses on a control, a right click and a press already taken alone", () => {
    const { surface, label, toggle, frame, press } = bar();
    press.onMouseDown(event(label, 1));
    press.onMouseDown(event(toggle, 1));
    press.onMouseDown(event(surface, 1, { button: 2 }));
    // An inner surface (the lights' spacer) already handled it.
    press.onMouseDown(event(surface, 1, { taken: true }));
    expect(frame.startDragging).not.toHaveBeenCalled();
  });

  it("answers a double click on its release, unless the mouse moved", () => {
    const { surface, frame, press } = bar();
    press.onMouseDown(event(surface, 2));
    // The second press of a double click is never a drag.
    expect(frame.startDragging).not.toHaveBeenCalled();
    press.onMouseUp(event(surface, 2));
    expect(frame.titleBarDoubleClick).toHaveBeenCalledTimes(1);

    press.onMouseDown(event(surface, 2));
    press.onMouseUp(event(surface, 2, { x: 140 }));
    expect(frame.titleBarDoubleClick).toHaveBeenCalledTimes(1);
  });
});
