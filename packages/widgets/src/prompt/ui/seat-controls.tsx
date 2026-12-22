/**
 * What every heading row of a prompt widget carries for MET-327, before
 * the session's tag: Reply on a card a newer one superseded, the pin, and —
 * only while the widget follows the reader, by CSS off its stuck state —
 * the way back to its seat. Folded to the pane's edge the card keeps only
 * what `data-seat-keep` marks, and its session tag (seat.css). One
 * component, so the running, done, error and kind faces read the same.
 *
 * Handed through context by the widget (`SeatProvider`): a face drawn with
 * no widget behind it (the marketing demo) has none, and shows nothing.
 */
import { createContext, useContext } from "react";
import { useTranslation } from "react-i18next";
import { CornerLeftUp, Pin, PinOff, Reply } from "lucide-react";
import { ControlButton } from "../../block-controls/control-button";

export type Seat = {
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
  const { pinned } = seat;
  return (
    <>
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
