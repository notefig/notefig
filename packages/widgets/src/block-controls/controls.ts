/**
 * A block's controls — the buttons on a prompt widget, a diff card, a
 * diagram — as one family: one look, and one way to reach them from the
 * keys.
 *
 * Look: a control is a `ControlButton` (./control-button.tsx) — the app's
 * Button, compact and quiet.
 *
 * Keys: a block is a scope (`CONTROL_SCOPE`), and its controls are the
 * elements marked `CONTROL_ATTRIBUTE` inside it, in the order the page
 * shows them — a scope inside another (a diagram in a widget's answer) has
 * its own. While the keys are on a block (`setControlKeys`), ⌥ with a digit
 * runs one, and ⌥⇧ with a digit picks one of a question's options
 * (`controlChordOf`, `runBlockControl`); either ⌥, as dictation waits a
 * moment before taking the right one's hold.
 *
 * Learning it: holding ⌥ shows each control's keycap, a `Kbd` with its
 * chord before its icon or label; now and then, as the keys come onto a
 * block, the keycaps flash up on their own (`flashControls`). The chords,
 * their matching and their text, are TanStack's (`matchesKeyboardEvent`,
 * `formatForDisplay`). Which block the keys are on is the editor's to say.
 *
 * A control that can't be used now (disabled, held in place unseen) leaves
 * the attribute off: it has no chord.
 */
import { dictationHoldKey } from "@notefig/dictation";
import {
  formatForDisplay,
  KeyStateTracker,
  matchesKeyboardEvent,
  parseHotkey,
  type Hotkey,
} from "@tanstack/react-hotkeys";
import "./controls.css";

/** Marks a block's control; its value names its family (`ControlFamily`). */
export const CONTROL_ATTRIBUTE = "data-block-control";
/** Marks a block: the scope its controls are numbered in. */
export const CONTROL_SCOPE = "data-control-scope";
/** On a scope, or the element just around it: the keys are on it. */
export const CONTROL_KEYS = "data-control-keys";
/** On a control's keycap: the chord it shows, written as it shows. */
export const CONTROL_KEY = "data-control-key";
/** On a scope while its keycaps flash up on their own. */
const CONTROL_FLASH = "data-control-flash";
/** On the page's root while ⌥ is down for a chord: keycaps show. */
const CHORD_HELD = "data-control-chord";

/** A scope's controls come in families, each numbered on its own with its
 *  own chord: the buttons (`""`) on ⌥ and a digit, so each keeps its
 *  number; a question's options (`"choice"`) on ⌥⇧ and a digit, the digit
 *  that picks them while the options have the keys. */
const FAMILIES = {
  "": (index: number) => `Alt+${index + 1}` as Hotkey,
  choice: (index: number) => `Alt+Shift+${index + 1}` as Hotkey,
};
export type ControlFamily = keyof typeof FAMILIES;
export type ControlChord = { family: ControlFamily; index: number };
const familyNames = Object.keys(FAMILIES) as ControlFamily[];

/** As many controls in a family as there are digits. */
const CHORDS = 9;

/** Every chord, parsed once: a key's match is checked on every keydown. */
const PARSED = familyNames.flatMap((family) =>
  Array.from({ length: CHORDS }, (_, index) => ({ family, index, hotkey: parseHotkey(FAMILIES[family](index)) })),
);

/** The control a key runs, by family and index; null for any other key. */
export function controlChordOf(event: KeyboardEvent): ControlChord | null {
  if (!event.altKey) return null;
  const chord = PARSED.find(({ hotkey }) => matchesKeyboardEvent(event, hotkey));
  return chord ? { family: chord.family, index: chord.index } : null;
}

/** Each family's chords, first and last, as the app's shortcuts list names
 *  them. */
export const CONTROL_CHORDS = {
  controls: { first: FAMILIES[""](0), last: FAMILIES[""](CHORDS - 1) },
  choices: { first: FAMILIES.choice(0), last: FAMILIES.choice(CHORDS - 1) },
};

/** A scope's controls of one family, in the order the page shows them; not
 *  its inner scopes', nor those not drawn (a style can hide one: the way
 *  back to a pinned card's seat, shown only while the card is away), which
 *  take no digit. */
export function blockControls(scope: Element, family: ControlFamily = ""): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(`[${CONTROL_ATTRIBUTE}="${family}"]`)].filter(
    (element) =>
      element.parentElement?.closest(`[${CONTROL_SCOPE}]`) === scope &&
      element.checkVisibility?.() !== false,
  );
}

/** Runs the scope's control a chord names, as a click would; false when it
 *  has none there. */
export function runBlockControl(scope: Element, { family, index }: ControlChord): boolean {
  const target = index < CHORDS ? blockControls(scope, family)[index] : undefined;
  target?.click();
  return target !== undefined;
}

/** Writes each control's chord on its keycap, as the order is now (past
 *  the ninth, none), with the width it opens to and its place in the
 *  order, for ./controls.css to open it. Folded, a keycap's chord
 *  overflows it: that is its width. */
function labelControls(scope: Element): void {
  // Every chord written first, then every width read, then written: one
  // layout for the block, not one per keycap.
  const keys = familyNames.flatMap((family) =>
    blockControls(scope, family).flatMap((control, index) => {
      const key = control.querySelector<HTMLElement>(`:scope > [${CONTROL_KEY}]`);
      if (!key) return [];
      key.setAttribute(CONTROL_KEY, index < CHORDS ? formatForDisplay(FAMILIES[family](index)) : "");
      return [key];
    }),
  );
  const widths = keys.map((key) => key.scrollWidth);
  keys.forEach((key, place) => {
    key.style.setProperty("--control-key-width", `${widths[place] + 1}px`);
    key.style.setProperty("--control-index", String(place));
  });
}

let relabelling: Set<Element> | null = null;

/** A control came or went in `element`'s block: its keycaps are renumbered
 *  in the next frame, once for every change in this one. Returns the
 *  block's scope. */
export function relabelControls(element: Element): Element | null {
  const scope = element.closest(`[${CONTROL_SCOPE}]`);
  if (!scope) return null;
  if (!relabelling) {
    const scopes = (relabelling = new Set());
    requestAnimationFrame(() => {
      relabelling = null;
      for (const each of scopes) if (each.isConnected) labelControls(each);
    });
  }
  relabelling.add(scope);
  return scope;
}

/** The scope of an element the keys are on: itself, or the one just in it. */
const scopeOf = (element: Element) =>
  element.hasAttribute(CONTROL_SCOPE) ? element : element.querySelector(`:scope > [${CONTROL_SCOPE}]`);

/** Whether ⌥ is down for a chord: any ⌥ but dictation's hold key, which
 *  holds for talking (it still runs a chord, before dictation starts). */
function chordHeld(tracker: KeyStateTracker): boolean {
  const alt = tracker.store.state.heldCodes.Alt;
  return alt !== undefined && alt !== dictationHoldKey();
}

/** Which keys are down, by their physical key — the app's one tracker,
 *  dictation's too — and the root's mark while ⌥ is down for a chord, the
 *  keycaps labelled as it goes down. It hears keys from when it is first
 *  asked for, so the keys going onto a block ask for it, before ⌥ can be
 *  pressed. */
function watchChord(): void {
  const tracker = KeyStateTracker.getInstance();
  if (watched === tracker) return;
  watched = tracker;
  tracker.store.subscribe(() => {
    const held = chordHeld(tracker);
    const root = document.documentElement;
    if (held === root.hasAttribute(CHORD_HELD)) return;
    if (held) {
      for (const element of document.querySelectorAll(`[${CONTROL_KEYS}]`)) {
        const scope = scopeOf(element);
        if (scope) labelControls(scope);
      }
    }
    root.toggleAttribute(CHORD_HELD, held);
  });
}
let watched: KeyStateTracker | null = null;

/** How long the keycaps stay up when they flash. */
const FLASH_MS = 1600;
/** How seldom they flash: the first time the keys come onto a block, then
 *  no more than this often. */
const FLASH_EVERY_MS = 10 * 60_000;
let lastFlash = -Infinity;

/** How long the keys rest on a block before it flashes: not under someone
 *  typing or moving through it. */
const FLASH_IDLE_MS = 500;
/** Calls off the flash waiting for the keys to rest. */
let waiting: (() => void) | null = null;

/** The keys just came onto `scope`'s block: now and then, once they rest
 *  there a moment, its keycaps flash up, to teach the chord. A key going
 *  down first calls it off, until the keys next come onto a block. */
export function flashControls(scope: Element): void {
  waiting?.();
  if (Date.now() - lastFlash < FLASH_EVERY_MS) return;
  const timer = setTimeout(() => {
    stop();
    const keysOn = scope.hasAttribute(CONTROL_KEYS) || scope.parentElement?.hasAttribute(CONTROL_KEYS);
    if (!keysOn || !familyNames.some((family) => blockControls(scope, family).length)) return;
    lastFlash = Date.now();
    labelControls(scope);
    scope.setAttribute(CONTROL_FLASH, "");
    setTimeout(() => scope.removeAttribute(CONTROL_FLASH), FLASH_MS);
  }, FLASH_IDLE_MS);
  const stop = () => {
    clearTimeout(timer);
    document.removeEventListener("keydown", stop, true);
    waiting = null;
  };
  document.addEventListener("keydown", stop, true);
  waiting = stop;
}

/** Puts the keys on `element` (a scope, or the element just around one),
 *  or takes them off; coming on, it may flash (`flashControls`). */
export function setControlKeys(element: HTMLElement, on: boolean): void {
  const was = element.hasAttribute(CONTROL_KEYS);
  element.toggleAttribute(CONTROL_KEYS, on);
  if (!on || was) return;
  watchChord();
  const scope = scopeOf(element);
  if (scope) flashControls(scope);
}

/** The attributes that put the keys on a node, for an editor decoration;
 *  the editor flashes its scope (`flashControls`) as they go on. */
export function controlKeysAttributes(): Record<string, string> {
  watchChord();
  return { [CONTROL_KEYS]: "" };
}
