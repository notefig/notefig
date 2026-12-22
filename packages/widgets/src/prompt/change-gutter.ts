/**
 * How sessions' changes look in the document: a thin bar in the editor's
 * left gutter beside every block a session changed, in the session's
 * colour — the dirty-diff gutter of a code editor. The text itself is never
 * styled.
 *
 * Every session's bars are always there, faint; the session pinned in the
 * document (./widgets-service.ts, `pinned`) draws its own at full strength,
 * so the widget that follows you and its changes read as one thing. A bar
 * says who made it on hover, and clicking it starts that session's review
 * there (`onPick`). Moving between changes is the widget's job
 * (./change-navigator.ts), which asks this module to reveal a block —
 * scroll it into view and pulse its bar so the eye lands on it. A block a
 * session only removed has no bar: there is nothing left to point at.
 *
 * The gutter is a layer beside the editor, not decorations on its blocks: a
 * nested list item's bar still lands in the gutter (block CSS cannot know
 * its depth), and ProseMirror's DOM is never touched. Like the minimap
 * rail, it is a plugin view — registering the plugin is the whole
 * installation.
 */
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, PluginView } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { promptChangesOf } from "./change-tracking";
import { sessionColor } from "./session-color";
import { glideTo } from "../widget-jump";
import type { PromptWidgetsApi } from "./widgets-service";

const gutterKey = new PluginKey("promptChangeGutter");

/** One session's mark on one changed block. */
export type PromptChangeMark = {
  /** Position before the block. */
  pos: number;
  taskId: string;
};

/**
 * The changed blocks, one mark per block and session, in document order. A
 * change inside a textblock (text written, or text removed from the line)
 * marks that block; a change between blocks (a whole block removed) has no
 * block left to mark.
 */
export function promptChangeMarks(state: EditorState): PromptChangeMark[] {
  const marks = new Map<string, PromptChangeMark>();
  for (const change of promptChangesOf(state)) {
    const $pos = state.doc.resolve(change.from);
    if (!$pos.parent.isTextblock) continue;
    const pos = $pos.before();
    marks.set(`${pos}:${change.taskId}`, { pos, taskId: change.taskId });
  }
  return [...marks.values()].sort((a, b) => a.pos - b.pos);
}

/** One session's marks, in document order. */
export function sessionMarks(state: EditorState, taskId: string): PromptChangeMark[] {
  return promptChangeMarks(state).filter((mark) => mark.taskId === taskId);
}

/** Gutter offset left of the text, and the spacing between two sessions'
 *  bars on one block (px). */
const GUTTER_OFFSET = 14;
const BAR_SPACING = 6;
/** How long a revealed bar stays emphasised. Cosmetic only. */
const PULSE_MS = 900;

/** A bar, with room for the pointer either side of it; faint until its
 *  session is the pinned one. Its name shows over it on hover. */
const BAR_CLASS =
  "group pointer-events-auto absolute w-[3px] -translate-x-1/2 cursor-pointer rounded-full bg-(--prompt-change) opacity-45 transition-[width,box-shadow,opacity] duration-300 before:absolute before:inset-y-0 before:-inset-x-1.5 before:content-[''] hover:opacity-100 data-[pinned]:opacity-100 data-[pulse]:w-[5px] data-[pulse]:opacity-100 data-[pulse]:shadow-[0_0_0_3px_var(--prompt-change-glow)] motion-reduce:transition-none";
const LABEL_CLASS =
  "pointer-events-none absolute top-0 right-3 hidden whitespace-nowrap rounded-md border border-border bg-popover px-1.5 py-0.5 text-[0.6875rem] text-popover-foreground shadow-sm group-hover:block";

const gutters = new WeakMap<EditorView, PromptChangeGutter>();

/**
 * Bring one of a session's changed blocks into view, the way a widget jump
 * does, and pulse its bar. The navigator's half of the contract; only the
 * pulse needs the plugin.
 */
export function revealPromptChange(view: EditorView, mark: PromptChangeMark): void {
  const dom = view.nodeDOM(mark.pos);
  if (dom instanceof HTMLElement) glideTo(view, dom);
  gutters.get(view)?.pulse(mark);
}

class PromptChangeGutter implements PluginView {
  private readonly layer: HTMLDivElement;
  private readonly resize: ResizeObserver | null;
  private lastKey = "";
  private observed = new Set<Element>();
  private pulsed: PromptChangeMark | null = null;
  private pulseTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly stops: (() => void)[];

  constructor(
    private readonly view: EditorView,
    private readonly documentPath: string,
    private readonly prompts: PromptWidgetsApi,
    private readonly onPick: (mark: PromptChangeMark) => void,
  ) {
    // A zero-height layer just before the editor: it scrolls with the
    // document, so marks placed once stay put until layout changes.
    this.layer = document.createElement("div");
    this.layer.setAttribute("data-prompt-change-gutter", "");
    this.layer.style.cssText = "position:relative;height:0;overflow:visible;pointer-events:none;";
    this.layer.addEventListener("mousedown", this.onMouseDown);
    view.dom.before(this.layer);
    // Reflow moves blocks without a transaction: a resized pane, a wrapped
    // line, a loaded image, a widget card growing. The editor element
    // itself often keeps its size (it fills the pane), so its top-level
    // blocks are watched too — a block moves only when something above it
    // changes size.
    this.resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.render(true));
    gutters.set(view, this);
    const redraw = () => this.render(false);
    // The pin moving, or a session's row (its colour, its title) arriving,
    // changes what is drawn without touching the document.
    this.stops = [prompts.subscribePins(redraw), prompts.sessions.subscribe(redraw)];
    this.render(true);
  }

  update(view: EditorView, previous: EditorState): void {
    // Selection-only updates move nothing; a doc change may move every
    // block below it, so marks are re-measured whenever it changes. So
    // they are when a decoration swapped a block's DOM (the pinned
    // widget's seat arriving): the element that will resize isn't the one
    // watched.
    if (view.state.doc === previous.doc && this.observed.size === 0) return;
    this.render(view.state.doc !== previous.doc || this.blocksReplaced());
  }

  private blocksReplaced(): boolean {
    const children = this.view.dom.children;
    if (children.length + 1 !== this.observed.size) return true;
    for (const child of children) if (!this.observed.has(child)) return true;
    return false;
  }

  destroy(): void {
    clearTimeout(this.pulseTimer);
    for (const stop of this.stops) stop();
    this.resize?.disconnect();
    gutters.delete(this.view);
    this.layer.remove();
  }

  pulse(mark: PromptChangeMark): void {
    clearTimeout(this.pulseTimer);
    this.pulsed = mark;
    this.render(true);
    this.pulseTimer = setTimeout(() => {
      this.pulsed = null;
      this.render(true);
    }, PULSE_MS);
  }

  /** A bar is a way into its session's review. Mousedown, not click: the
   *  editor would take the press for a caret placement first. */
  private readonly onMouseDown = (event: MouseEvent) => {
    const bar = (event.target as Element).closest<HTMLElement>("[data-prompt-change-mark]");
    if (!bar || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.onPick({ pos: Number(bar.dataset.pos), taskId: bar.dataset.promptChangeMark! });
  };

  /**
   * Watch the editor and its top-level blocks while there are marks to keep
   * in place, nothing when there are none. Only the difference is applied:
   * every observe() reports once straight away, so re-observing on each
   * render would re-render forever.
   */
  private observeLayout(active: boolean): void {
    if (!this.resize) return;
    const next = new Set<Element>(active ? [this.view.dom, ...this.view.dom.children] : []);
    for (const el of this.observed) if (!next.has(el)) this.resize.unobserve(el);
    for (const el of next) if (!this.observed.has(el)) this.resize.observe(el);
    this.observed = next;
  }

  private render(force: boolean): void {
    const marks = promptChangeMarks(this.view.state);
    const pinned = this.prompts.pinned(this.documentPath);
    const key = JSON.stringify([marks, pinned, marks.map((mark) => this.prompts.sessions.get(mark.taskId))]);
    if (!force && key === this.lastKey) return;
    this.lastKey = key;
    this.layer.replaceChildren();
    this.observeLayout(marks.length > 0);
    if (marks.length > 0) this.layer.append(...this.bars(marks, pinned));
  }

  /** A bar per mark beside its block; a block two sessions changed gets
   *  their bars side by side. */
  private bars(marks: PromptChangeMark[], pinned: string | null): HTMLDivElement[] {
    const origin = this.layer.getBoundingClientRect();
    const gutterX = this.view.dom.getBoundingClientRect().left - origin.left - GUTTER_OFFSET;
    const barsOnBlock = new Map<number, number>();
    const bars: HTMLDivElement[] = [];
    for (const mark of marks) {
      const dom = this.view.nodeDOM(mark.pos);
      if (!(dom instanceof HTMLElement)) continue;
      const box = dom.getBoundingClientRect();
      const index = barsOnBlock.get(mark.pos) ?? 0;
      barsOnBlock.set(mark.pos, index + 1);
      const session = this.prompts.sessions.get(mark.taskId);
      const bar = markBar(mark, session?.colorSlot, session?.title ?? "", {
        left: gutterX - index * BAR_SPACING,
        top: box.top - origin.top,
        height: box.height,
      });
      bar.toggleAttribute("data-pinned", mark.taskId === pinned);
      bar.toggleAttribute("data-pulse", this.isPulsed(mark));
      bars.push(bar);
    }
    return bars;
  }

  private isPulsed(mark: PromptChangeMark): boolean {
    return this.pulsed?.pos === mark.pos && this.pulsed.taskId === mark.taskId;
  }
}

/** One mark: a bar spanning its block, with room around it for the
 *  pointer, and the session's name for when it is over it. */
function markBar(
  mark: PromptChangeMark,
  slot: number | undefined,
  title: string,
  at: { left: number; top: number; height: number },
): HTMLDivElement {
  const el = document.createElement("div");
  el.dataset.promptChangeMark = mark.taskId;
  el.dataset.pos = String(mark.pos);
  el.className = BAR_CLASS;
  el.style.setProperty("--prompt-change", sessionColor(slot));
  el.style.setProperty("--prompt-change-glow", sessionColor(slot, 0.25));
  el.style.left = `${at.left}px`;
  el.style.top = `${at.top}px`;
  el.style.height = `${at.height}px`;
  if (title) {
    const label = document.createElement("span");
    label.className = LABEL_CLASS;
    label.textContent = title;
    el.append(label);
  }
  return el;
}

export function promptChangeGutterPlugin(
  documentPath: string,
  prompts: PromptWidgetsApi,
  onPick: (view: EditorView, mark: PromptChangeMark) => void,
): Plugin {
  return new Plugin({
    key: gutterKey,
    view: (view) => new PromptChangeGutter(view, documentPath, prompts, (mark) => onPick(view, mark)),
  });
}
