/**
 * Jumping to a widget (MET-325): the scroll the minimap's dots and the
 * navigation hotkeys share. The page moves only when the widget isn't
 * already in view, and then as little as it can, so the user can follow
 * where they went:
 *
 * - The widget in view whole: the page stays.
 * - Within a viewport of travel: the shortest scroll that shows all of it.
 * - Further: centered, with context on both sides.
 * - Taller than the viewport: its input in view, the rest of the viewport
 *   filled with the widget.
 */
import type { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { findScroller } from "./scroller";

/** A vertical extent, in the scrolled content's coordinates. */
export type Extent = { top: number; bottom: number };

export type JumpLayout = {
  widget: Extent;
  /** Where the widget takes input, when it does now. */
  input: Extent | null;
  /** The viewport's height. */
  height: number;
  /** The furthest the content scrolls. */
  maxScroll: number;
};

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/** What must be in view: the whole widget, or of one taller than the
 *  viewport, its input (of a long input, the end, where the caret is). */
function mustShow({ widget, input, height }: JumpLayout): Extent | null {
  if (widget.bottom - widget.top <= height) return widget;
  return input && { top: Math.max(input.top, input.bottom - height / 2), bottom: input.bottom };
}

/**
 * The scroll position nearest `from` that shows the widget: `from` itself
 * when it already does. A position that has to change leaves `margin`
 * between what it brings in and the viewport's edge, where there is room.
 */
export function nearestScroll(from: number, layout: JumpLayout, margin: number): number {
  const { widget, height, maxScroll } = layout;
  const shown = mustShow(layout);
  const tall = widget.bottom - widget.top > height;
  let top = from;
  if (shown && (from > shown.top + 1 || from < shown.bottom - height - 1)) {
    const room = Math.min(margin, (height - (shown.bottom - shown.top)) / 2);
    top = clamp(from, shown.bottom - height + room, shown.top - room);
  }
  // Nothing but the widget in view. The input stays there: it is in it.
  if (tall) top = clamp(top, widget.top, widget.bottom - height);
  return clamp(top, 0, maxScroll);
}

/** The position with the widget (its input, when it is taller than the
 *  viewport) in the middle. */
function centeredScroll(layout: JumpLayout): number {
  const { top, bottom } = mustShow(layout) ?? layout.widget;
  return (top + bottom - layout.height) / 2;
}

/** Of the viewport's height, kept clear beside a widget brought into view. */
const MARGIN = 0.1;

/** Where a jump from `from` lands. `far` is settled once, as it starts. */
export function jumpTarget(from: number, layout: JumpLayout, far: boolean): number {
  return nearestScroll(far ? centeredScroll(layout) : from, layout, layout.height * MARGIN);
}

/** Whether the widget is more than a viewport of travel away. */
export function isFar(from: number, layout: JumpLayout): boolean {
  return Math.abs(jumpTarget(from, layout, false) - from) > layout.height;
}

/** The widget's draft or, while a running round hides that, the permission
 *  it asks for. */
const INPUTS = ["[data-prompt-draft]", "[data-permission-card]"];

const isShown = (element: Element) => element.getClientRects().length > 0;

function measure(scroller: HTMLElement, widget: HTMLElement): JumpLayout {
  const origin = scroller.getBoundingClientRect().top + scroller.clientTop - scroller.scrollTop;
  const extent = (element: Element): Extent => {
    const { top, bottom } = element.getBoundingClientRect();
    return { top: top - origin, bottom: bottom - origin };
  };
  const input = INPUTS.map((selector) => widget.querySelector(selector)).find((el) => el && isShown(el));
  return {
    widget: extent(widget),
    input: input ? extent(input) : null,
    height: scroller.clientHeight,
    maxScroll: scroller.scrollHeight - scroller.clientHeight,
  };
}

const sameExtent = (a: Extent | null, b: Extent | null) =>
  a === b || (!!a && !!b && Math.abs(a.top - b.top) < 1 && Math.abs(a.bottom - b.bottom) < 1);

/** Quick at any distance; a longer way takes a little longer. */
const glideMs = (distance: number) => (distance < 1 ? 0 : Math.min(300, 160 + distance * 0.1));
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** A card animates its height, and may start to only some frames after the
 *  jump: how long after landing it is given to, and followed at most. */
const SETTLE_MS = 350;
const FOLLOW_MS = 1000;

const MODIFIERS = new Set(["Alt", "Control", "Meta", "Shift"]);
/** Keys that scroll the page and leave the caret where it is. */
const SCROLLS_PAGE = new Set(["PageUp", "PageDown", "Home", "End"]);

/** Wheel events closer together than this are one gesture. */
const GESTURE_GAP_MS = 100;

/**
 * Whether a wheel event during a jump is held back from the page. All are
 * while it glides, at most 300ms: whether one is the user's or the momentum
 * of a flick made before can't be told apart in that time, and the caret is
 * already there. Once landed, only what goes on weakening without a pause
 * is momentum; anything else is the user's.
 */
export function wheelHold(): (event: { deltaY: number; timeStamp: number }, landed: boolean) => boolean {
  let held: { strength: number; at: number } | null = null;
  return ({ deltaY, timeStamp }, landed) => {
    const strength = Math.abs(deltaY);
    if (landed && !(held && timeStamp - held.at < GESTURE_GAP_MS && strength < held.strength)) return false;
    held = { strength, at: timeStamp };
    return true;
  };
}

/** Ends the jump under way in a scroller. */
const underWay = new WeakMap<HTMLElement, () => void>();

/**
 * Go to the widget at `pos`: `land` puts the focus and the selection where
 * the jump wants them, then the page glides there. In that order, and with
 * a glide of our own: WebKit scrolls to a caret as it is placed, which
 * cancels a native smooth scroll, and Chromium's takes up to 1.5s.
 */
export function jumpToWidget(view: EditorView, pos: number, land: () => void): void {
  const scroller = findScroller(view.dom);
  underWay.get(scroller)?.();
  const from = scroller.scrollTop;
  land();
  const widget = view.nodeDOM(pos);
  if (widget instanceof HTMLElement && isShown(widget)) glide(view, scroller, widget, from);
}

/**
 * Bring an element of the document into view the way a jump does, the
 * selection left where it is: a changed block a review steps to, or a
 * widget's seat (./prompt/seat.ts).
 */
export function glideTo(view: EditorView, element: HTMLElement): void {
  const scroller = findScroller(view.dom);
  underWay.get(scroller)?.();
  if (isShown(element)) glide(view, scroller, element, scroller.scrollTop);
}

function glide(view: EditorView, scroller: HTMLElement, widget: HTMLElement, from: number): void {
  // Taking the focus may have scrolled.
  scroller.scrollTop = from;
  let last = measure(scroller, widget);
  const far = isFar(from, last);
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const duration = reduced ? 0 : glideMs(Math.abs(jumpTarget(from, last, far) - from));
  let startedAt: number | null = null;
  let landedAt: number | null = null;
  let hurried = duration === 0;

  /** The selection as the last key went down. */
  let atKey: Selection | null = null;
  /** Whether a key has taken the caret (or the block selection) elsewhere. */
  const caretLeft = () => {
    const { selection } = view.state;
    if (!atKey || selection.eq(atKey)) return false;
    return view.nodeDOM(selection.from) !== widget && !widget.contains(view.domAtPos(selection.from).node);
  };

  /** One frame on the way. Aimed anew each time: the layout may move. */
  const approach = (now: number) => {
    startedAt ??= now;
    const progress = hurried ? 1 : Math.min(1, (now - startedAt) / duration);
    scroller.scrollTop = from + (jumpTarget(from, last, far) - from) * easeOut(progress);
    if (progress === 1) landedAt = now;
  };

  /** One frame after landing: keeps the widget in view while its layout
   *  still moves. False once it is done. */
  const follow = (now: number, landed: number, before: JumpLayout): boolean => {
    if (sameExtent(before.widget, last.widget) && sameExtent(before.input, last.input)) {
      return now - landed < SETTLE_MS;
    }
    const top = nearestScroll(scroller.scrollTop, last, 0);
    if (Math.abs(top - scroller.scrollTop) >= 1) scroller.scrollTop = top;
    return now - landed < FOLLOW_MS;
  };

  let frame = requestAnimationFrame(function step(now) {
    // Nothing left to go to, or the user is elsewhere.
    if (view.isDestroyed || !isShown(widget) || caretLeft()) return stop();
    const before = last;
    last = measure(scroller, widget);
    if (landedAt === null) approach(now);
    else if (!follow(now, landedAt, before)) return stop();
    frame = requestAnimationFrame(step);
  });

  /** A key acts on where the jump goes, not on somewhere along the way. */
  const onKey = (event: KeyboardEvent) => {
    if (MODIFIERS.has(event.key)) return;
    atKey = view.state.selection;
    if (landedAt === null) {
      scroller.scrollTop = jumpTarget(from, last, far);
      // Taking the focus may scroll until the first frame, which then lands
      // there again; after it, what the key scrolls to stands.
      if (startedAt === null) hurried = true;
      else landedAt = performance.now();
    }
    if (SCROLLS_PAGE.has(event.key)) stop();
  };
  const holds = wheelHold();
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY === 0) return;
    if (!holds(event, landedAt !== null)) stop();
    else if (event.cancelable) event.preventDefault();
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    scroller.removeEventListener("pointerdown", stop, true);
    scroller.removeEventListener("touchstart", stop, true);
    scroller.removeEventListener("wheel", onWheel, true);
    document.removeEventListener("keydown", onKey, true);
    underWay.delete(scroller);
  };
  scroller.addEventListener("pointerdown", stop, true);
  scroller.addEventListener("touchstart", stop, { capture: true, passive: true });
  scroller.addEventListener("wheel", onWheel, { capture: true, passive: false });
  document.addEventListener("keydown", onKey, true);
  underWay.set(scroller, stop);
}
