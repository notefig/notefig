/**
 * The pinned session's widget follows the reader (MET-327). It keeps its
 * place in the document — that place is its seat, a dashed outline it sits
 * in — and when the reader scrolls it out of view it sticks to the
 * pane's edge, folded down to its heading row: the stepper, the pin, the way
 * back. Scrolling back to the seat, it settles into it. Nothing moves the
 * page: the sticking is CSS `position: sticky` on the widget's own node,
 * so its place in the layout never changes, and the fold is a clip that
 * follows the scroll: the card's bottom keeps to its seat's until only its
 * heading row is left.
 *
 * Which widget is the pinned session's is read off the document — the node
 * whose `taskId` is the session pinned here — so a decoration marks it, and
 * the decoration follows the pin: the plugin hears the pin move and
 * re-decorates. Whether it is stuck, and how tall it is, is layout: the
 * plugin view measures that on scroll and resize, a frame at a time, and
 * writes it on the node's DOM as attributes and CSS variables — no React
 * render, no transaction.
 *
 * A widget nested in a list sticks within its list item: a sticky box never
 * leaves its parent.
 */
if (typeof document !== "undefined") void import("./seat.css");

import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { indexedNodes } from "../node-index";
import { findScroller } from "../scroller";
import { UI_ONLY_TRANSACTION_META } from "../define-widget";
import { PROMPT_NODE_NAME } from "./node";
import { sessionColor } from "./session-color";
import { stepPromptChange } from "./change-navigator";
import { sessionMarks } from "./change-gutter";
import type { PromptWidgetsApi } from "./widgets-service";

const seatKey = new PluginKey<string | null>("promptSeat");

/**
 * Where the pinned session's widget is in this document, if it is. A
 * session can have several — earlier cards stay until the user dismisses
 * them — and the one that follows the reader is the one last talked
 * through: the one on its latest turn (turn ids ascend).
 */
export function pinnedWidget(
  state: EditorState,
  prompts: Pick<PromptWidgetsApi, "get">,
): { pos: number; size: number } | null {
  const pinned = seatKey.getState(state);
  if (!pinned) return null;
  let best: { pos: number; size: number; turn: string } | null = null;
  for (const { pos, node } of indexedNodes(state, PROMPT_NODE_NAME)) {
    if (node.attrs.taskId !== pinned) continue;
    const turn = prompts.get(node.attrs.blobId as string).boundTurnId ?? "";
    if (!best || turn >= best.turn) best = { pos, size: node.nodeSize, turn };
  }
  return best && { pos: best.pos, size: best.size };
}

/** A folded widget shows this much of itself when no heading row is
 *  marked (px). */
const FALLBACK_HEAD = 40;

function seatElement(slot: number | undefined): HTMLElement {
  const seat = document.createElement("div");
  seat.setAttribute("data-prompt-seat", "");
  seat.contentEditable = "false";
  seat.style.setProperty("--seat-color", sessionColor(slot, 0.5));
  return seat;
}

class SeatView {
  private frame = 0;
  private readonly scroller: HTMLElement;
  private readonly resize: ResizeObserver | null;
  private watched: HTMLElement | null = null;
  private readonly stops: (() => void)[];

  constructor(
    private readonly view: EditorView,
    private readonly documentPath: string,
    private readonly prompts: PromptWidgetsApi,
  ) {
    this.scroller = findScroller(view.dom);
    this.scroller.addEventListener("scroll", this.schedule, { passive: true });
    this.resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(this.schedule);
    // Re-decorated on every pin, the same session's included: which of its
    // cards follows the reader is read off the service, not the document.
    // Session rows change all the time; only the pinned one's colour is drawn.
    let slot = this.slot();
    const repin = () => {
      slot = this.slot();
      queueMicrotask(() => {
        if (view.isDestroyed) return;
        view.dispatch(
          view.state.tr
            .setMeta(seatKey, prompts.pinned(documentPath))
            .setMeta(UI_ONLY_TRANSACTION_META, true)
            .setMeta("addToHistory", false),
        );
      });
    };
    const recolor = () => {
      if (this.slot() !== slot) repin();
    };
    this.stops = [prompts.subscribePins(repin), prompts.sessions.subscribe(recolor)];
    repin();
  }

  update(): void {
    this.schedule();
  }

  private slot(): number | undefined {
    const pinned = this.prompts.pinned(this.documentPath);
    return pinned ? this.prompts.sessions.get(pinned)?.colorSlot : undefined;
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.scroller.removeEventListener("scroll", this.schedule);
    this.resize?.disconnect();
    for (const stop of this.stops) stop();
  }

  private readonly schedule = () => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.measure();
    });
  };

  /** Is the pinned widget stuck, and to which edge: compared with its
   *  seat, which never leaves its place. */
  private measure(): void {
    const card = this.watch();
    const seat = card?.previousElementSibling as HTMLElement | null | undefined;
    if (!card || !seat?.matches("[data-prompt-seat]")) return;
    const height = card.offsetHeight;
    const head = foldedHeight(card, height);
    const offset = seatOffset(seat, card);
    card.style.setProperty("--seat-height", `${height}px`);
    card.style.setProperty("--seat-head", `${head}px`);
    outline(seat, card, offset);
    const away = card.getBoundingClientRect().top - (seat.getBoundingClientRect().top + offset);
    const stuck = Math.abs(away) < 1 ? null : away > 0 ? "top" : "bottom";
    card.style.setProperty("--seat-fold", `${foldOf(stuck, height - head, away)}px`);
    if (stuck) card.dataset.stuck = stuck;
    else delete card.dataset.stuck;
  }

  /** The pinned widget's node, watched for size; a card the pin left is
   *  back in its place. */
  private watch(): HTMLElement | null {
    const found = pinnedWidget(this.view.state, this.prompts);
    const dom = found ? this.view.nodeDOM(found.pos) : null;
    const card = dom instanceof HTMLElement ? dom : null;
    if (card === this.watched) return card;
    if (this.watched) {
      this.resize?.unobserve(this.watched);
      delete this.watched.dataset.stuck;
    }
    if (card) this.resize?.observe(card);
    this.watched = card;
    return card;
  }
}

/** Draw the seat's outline around the card box as it sits at rest — the
 *  box, not the node, which can be wider or taller than what shows — so
 *  the gap is the same on every side. */
function outline(seat: HTMLElement, card: HTMLElement, offset: number): void {
  const node = card.getBoundingClientRect();
  const box = (card.querySelector<HTMLElement>("[data-seat-card]") ?? card).getBoundingClientRect();
  const at = seat.getBoundingClientRect();
  seat.style.setProperty("--seat-top", `${offset + box.top - node.top}px`);
  seat.style.setProperty("--seat-height", `${box.height}px`);
  seat.style.setProperty("--seat-left", `${box.left - at.left}px`);
  seat.style.setProperty("--seat-right", `${at.right - box.right}px`);
}

/** How much of the card a fold hides. Stuck to the top, as far as its seat
 *  has gone past the edge, down to its heading row: its bottom keeps to
 *  the seat's, so it leaves and comes back with the page, never in one
 *  step. Stuck to the bottom its body would hang past the edge: down to its
 *  heading row. */
function foldOf(stuck: "top" | "bottom" | null, foldable: number, away: number): number {
  if (stuck === "top") return Math.min(foldable, away);
  return stuck === "bottom" ? foldable : 0;
}

/** How much of the card shows folded: its heading row, with as much room
 *  below it as the card has above it, so the row sits in the middle. */
function foldedHeight(card: HTMLElement, height: number): number {
  const head = card.querySelector<HTMLElement>("[data-seat-head]");
  if (!head) return Math.min(height, FALLBACK_HEAD);
  const box = card.querySelector<HTMLElement>("[data-seat-card]") ?? card;
  const row = head.getBoundingClientRect();
  const room = row.top - box.getBoundingClientRect().top;
  return Math.min(height, row.bottom - card.getBoundingClientRect().top + room);
}

/** Where the card's top is below its seat's, unstuck. The seat has no
 *  height, so the margins around it collapse through it: its top is past
 *  the block above's bottom margin, and the card's own top margin shows
 *  only where it is the larger of the two. */
function seatOffset(seat: HTMLElement, card: HTMLElement): number {
  const margin = parseFloat(getComputedStyle(card).marginTop) || 0;
  const above = seat.previousElementSibling;
  const aboveMargin = above ? parseFloat(getComputedStyle(above).marginBottom) || 0 : 0;
  return Math.max(0, margin - aboveMargin);
}

export function promptSeatPlugin(documentPath: string, prompts: PromptWidgetsApi): Plugin {
  return new Plugin<string | null>({
    key: seatKey,
    state: {
      init: () => prompts.pinned(documentPath),
      apply: (tr, pinned) => {
        const meta = tr.getMeta(seatKey) as string | null | undefined;
        return meta === undefined ? pinned : meta;
      },
    },
    props: {
      // ⌥⇧↓ / ⌥⇧↑: the shown session's next or previous change from the
      // caret — the pinned session's when none is shown, which shows them.
      // Left to the editor while that session has none here.
      handleKeyDown(view, event) {
        if (!event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey) return false;
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return false;
        const taskId = prompts.review.reviewing() ?? prompts.pinned(documentPath);
        if (!taskId || sessionMarks(view.state, taskId).length === 0) return false;
        prompts.review.setReviewing(taskId);
        stepPromptChange(view, taskId, event.key === "ArrowDown" ? 1 : -1);
        return true;
      },
      decorations(state) {
        const found = pinnedWidget(state, prompts);
        const pinned = seatKey.getState(state);
        if (!found || !pinned) return DecorationSet.empty;
        const session = prompts.sessions.get(pinned);
        return DecorationSet.create(state.doc, [
          Decoration.widget(found.pos, () => seatElement(session?.colorSlot), {
            side: -1,
            key: `seat:${pinned}:${session?.colorSlot ?? ""}`,
            ignoreSelection: true,
          }),
          Decoration.node(found.pos, found.pos + found.size, {
            "data-prompt-pinned": "",
            style: `--seat-color: ${sessionColor(session?.colorSlot, 0.55)}`,
          }),
        ]);
      },
    },
    view: (view) => new SeatView(view, documentPath, prompts),
  });
}
