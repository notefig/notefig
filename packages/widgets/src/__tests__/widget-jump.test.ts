/** Where a jump to a widget lands (MET-325): `widget-jump.ts`'s geometry,
 *  over a viewport 1000 high in a document 10000 tall. The glide itself
 *  needs a real layout: desktop's tests/editor/markdown-editor.spec.ts. */
import { describe, expect, it } from "vitest";
import { isFar, jumpTarget, nearestScroll, wheelHold, type Extent, type JumpLayout } from "../widget-jump";

const layout = (widget: Extent, input: Extent | null = null): JumpLayout => ({
  widget,
  input,
  height: 1000,
  maxScroll: 9000,
});

/** Where a jump from `from` lands, as the glide asks. */
const land = (from: number, at: JumpLayout) => jumpTarget(from, at, isFar(from, at));

describe("a widget that fits the viewport", () => {
  const widget = layout({ top: 3000, bottom: 3200 });

  it("already in view, even at its edge, stays where it is", () => {
    expect(land(2500, widget)).toBe(2500);
    expect(land(3000, widget)).toBe(3000);
    expect(land(2200, widget)).toBe(2200);
  });

  it("partly or just out of view, comes in by the shortest way, clear of the edge", () => {
    expect(land(2100, widget)).toBe(2300); // cut off below
    expect(land(1900, widget)).toBe(2300); // under the fold
    expect(land(3100, widget)).toBe(2900); // cut off above
    expect(land(3500, widget)).toBe(2900); // above the fold
  });

  it("more than a viewport away, lands centered from either side", () => {
    expect(land(0, widget)).toBe(2600);
    expect(land(8000, widget)).toBe(2600);
  });

  it("nearly as tall as the viewport, shares what room there is", () => {
    expect(land(2500, layout({ top: 3000, bottom: 3960 }))).toBe(2980);
  });

  it("stops at the document's edges", () => {
    expect(land(500, layout({ top: 20, bottom: 200 }))).toBe(0);
    expect(land(8500, layout({ top: 9800, bottom: 9990 }))).toBe(9000);
  });
});

describe("a widget taller than the viewport", () => {
  const widget = { top: 3000, bottom: 5000 };
  const replyRow = layout(widget, { top: 4900, bottom: 4980 });

  it("shows its input, and nothing but the widget", () => {
    for (const from of [0, 2500, 3000, 3500, 4500, 8000]) {
      const top = land(from, replyRow);
      expect(top).toBeGreaterThanOrEqual(widget.top);
      expect(top + 1000).toBeLessThanOrEqual(widget.bottom);
      expect(top).toBeLessThanOrEqual(4900);
      expect(top + 1000).toBeGreaterThanOrEqual(4980);
    }
  });

  it("stays when the input is in view and the widget fills the viewport", () => {
    expect(land(3990, replyRow)).toBe(3990);
  });

  it("fills the viewport when only its input was in view", () => {
    expect(land(4800, replyRow)).toBe(4000);
  });

  it("with its input at the top, goes no further than it has to", () => {
    const composer = layout(widget, { top: 3010, bottom: 3050 });
    expect(land(2500, composer)).toBe(3000);
    expect(land(3500, composer)).toBe(3000);
  });

  it("shows the end of an input taller than the viewport, where the caret is", () => {
    const top = land(2900, layout(widget, { top: 3010, bottom: 4600 }));
    expect(top).toBe(3700);
  });

  it("without an input, shows as much of itself as fits", () => {
    expect(land(2500, layout(widget))).toBe(3000);
    expect(land(3400, layout(widget))).toBe(3400);
    expect(land(4700, layout(widget))).toBe(4000);
  });
});

it("following a card that grows after landing goes only as far as it grew", () => {
  expect(nearestScroll(2300, layout({ top: 3000, bottom: 3300 }), 0)).toBe(2300);
  expect(nearestScroll(2300, layout({ top: 3000, bottom: 3340 }), 0)).toBe(2340);
});

describe("the wheel during a jump", () => {
  /** Which events are held: [deltaY, timeStamp, landed]. */
  const held = (events: Array<[number, number, boolean]>) => {
    const holds = wheelHold();
    return events.map(([deltaY, timeStamp, landed]) => holds({ deltaY, timeStamp }, landed));
  };

  it("is held while the page glides, a merged event of a flick's tail too", () => {
    expect(held([[48, 10, false], [35, 26, false], [64, 90, false], [-20, 300, false]])).toEqual([true, true, true, true]);
  });

  it("after landing, is held only while the tail runs out", () => {
    expect(held([[40, 10, false], [30, 26, true], [12, 42, true], [1, 58, true]])).toEqual([true, true, true, true]);
    expect(held([[40, 10, false], [40, 26, true]])).toEqual([true, false]); // a steady scroll
    expect(held([[40, 10, false], [30, 200, true]])).toEqual([true, false]); // after a pause
  });

  it("first turned after landing, is the user's", () => {
    expect(held([[3, 500, true]])).toEqual([false]);
  });
});
