/**
 * What every heading row of a prompt widget carries for MET-327, before
 * the session's tag: where the caret is among its session's changes in
 * this document (2/5, a click goes to the next; ✓ when done reviewing), the
 * pin, and — only while the widget follows the reader, by CSS off its stuck
 * state — the way back to its seat. Folded to the pane's edge the card
 * keeps only what `data-seat-keep` marks, and its session tag (seat.css). One component, so the running, done, error and kind faces
 * read the same, and the review is just the pinned widget with its stepper
 * in use.
 *
 * Handed through context by the widget (`SeatProvider`): a face drawn with
 * no widget behind it (the marketing demo) has none, and shows nothing.
 */
import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";
import { Check, CornerLeftUp, Pin, PinOff, Reply } from "lucide-react";
import { ControlButton } from "../../block-controls/control-button";
import type { PromptChangeNavigation } from "../change-navigator";

export type Seat = {
  changes: PromptChangeNavigation;
  pinned: boolean;
  /** Where an unbound draft goes: the session pinned in its document
   *  unless Tab aimed it elsewhere. The draft row's picker shows it. */
  aimed: string | null;
  togglePin(): void;
  /** On a card a newer one superseded: open its reply here. */
  reply: (() => void) | null;
  /** Glide back to where the widget lives in the document. */
  backToSeat(): void;
};

const SeatContext = createContext<Seat | null>(null);
export const SeatProvider = SeatContext.Provider;

/** The session a draft row's picker shows: its own, else where an
 *  unbound draft is aimed. */
export function useShownSession(boundTaskId: string | null | undefined): string | null {
  const seat = useContext(SeatContext);
  return boundTaskId ?? seat?.aimed ?? null;
}

export function SeatControls() {
  const seat = useContext(SeatContext);
  const { t } = useTranslation();
  if (!seat) return null;
  const { changes, pinned } = seat;
  return (
    <>
      {changes.count > 0 && (
        <span className="flex items-center" data-change-stepper="">
          {/* Which change the caret is in; a click goes to the next.
              ⌥⇧↓ / ⌥⇧↑ step from the caret. */}
          <ControlButton
            shape="label"
            data-seat-keep=""
            className="min-w-7 justify-center tabular-nums"
            title={t("promptChangesNext")}
            aria-label={t("promptChangesNext")}
            onClick={changes.next}
          >
            {t("promptChangesPosition", {
              index: changes.index === null ? "–" : changes.index + 1,
              count: changes.count,
            })}
          </ControlButton>
          <ControlButton
            data-seat-keep=""
            title={t("promptChangesDone")}
            aria-label={t("promptChangesDone")}
            onClick={changes.clear}
          >
            <Check />
          </ControlButton>
        </span>
      )}
      {seat.reply && (
        <ControlButton shape="label" title={t("promptReplyHere")} onClick={seat.reply}>
          <Reply />
          {t("promptReplyHere")}
        </ControlButton>
      )}
      {/* Shown by CSS only while the widget follows the reader. */}
      <ControlButton
        data-seat-back=""
        data-seat-keep=""
        title={t("promptBackToSeat")}
        aria-label={t("promptBackToSeat")}
        onClick={seat.backToSeat}
      >
        <CornerLeftUp />
      </ControlButton>
      <ControlButton
        title={pinned ? t("promptUnpin") : t("promptPin")}
        aria-label={pinned ? t("promptUnpin") : t("promptPin")}
        aria-pressed={pinned}
        onClick={seat.togglePin}
      >
        {pinned ? <PinOff /> : <Pin />}
      </ControlButton>
    </>
  );
}
