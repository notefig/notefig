/**
 * A soft chime when a notification arrives (modules/notifications), whether
 * or not it toasts and whether or not the window is focused: the app has no
 * system notifications yet, so this is how a session asking reaches someone
 * in another app.
 *
 * Every arrival may ring, but at most one chime in any few seconds: a burst
 * (three sessions finishing together) is one sound, the most pressing of
 * what arrived together. The user can mute it for a while or for good, in
 * the app settings namespace (hooks/use-app-settings.ts), read here
 * directly as dictation reads its own.
 */
import { defineModule } from "@notefig/core";
import { kvModule } from "@/modules/kv";
import {
  notificationsModule,
  type NotificationUrgency,
} from "@/modules/notifications";
import { createWebAudioPlayer } from "./web-audio";

/** Sine notes, each swelling in over `attack` ms and fading out over
 *  `decay` ms; `at` is when a note starts, in ms. */
export interface Chime {
  volume: number;
  attack: number;
  decay: number;
  notes: readonly { hz: number; at: number }[];
}

/** One family around F♯4–B4: news a single held note, an ask rising (a
 *  question), an error falling from where the ask starts. */
export const CHIMES: Record<NotificationUrgency, Chime> = {
  // G♯4 → B4: a minor third, which rings clean where the notes overlap.
  ask: { volume: 0.05, attack: 17, decay: 740, notes: [{ hz: 415.3, at: 0 }, { hz: 493.9, at: 70 }] },
  // F♯4.
  news: { volume: 0.04, attack: 4, decay: 1010, notes: [{ hz: 370, at: 0 }] },
  // G♯4 → F♯4.
  error: { volume: 0.05, attack: 4, decay: 650, notes: [{ hz: 415.3, at: 0 }, { hz: 370, at: 90 }] },
};

/** After a chime, this long before another. */
export const CHIME_QUIET_MS = 4_000;

/** When the sounds come back: a time, never, or null while they're on. */
export type ChimesMutedUntil = number | "forever" | null;

export const CHIMES_MUTED_KEY = "notificationSoundsMutedUntil";
const SETTINGS = "settings";

export function isMuted(until: ChimesMutedUntil, now: number): boolean {
  return until === "forever" || (until !== null && until > now);
}

const PRESSING: NotificationUrgency[] = ["news", "error", "ask"];
const morePressing = (a: NotificationUrgency | null, b: NotificationUrgency) =>
  a !== null && PRESSING.indexOf(a) > PRESSING.indexOf(b) ? a : b;

export function createChimes(deps: {
  /** False when it can't sound now: dropped, and not counted as rung. */
  play: (chime: Chime) => boolean;
  mutedUntil: () => Promise<ChimesMutedUntil>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let lastRang = -Infinity;
  /** What arrived together, waiting on the mute read: rung as one. */
  let waiting: NotificationUrgency | null = null;
  return {
    async ring(urgency: NotificationUrgency) {
      const first = waiting === null;
      waiting = morePressing(waiting, urgency);
      if (!first) return;
      let chime = urgency;
      // Settled either way: a failed read must not leave later arrivals
      // waiting on it.
      const until = await deps.mutedUntil().finally(() => {
        chime = waiting ?? urgency;
        waiting = null;
      });
      if (isMuted(until, now()) || now() - lastRang < CHIME_QUIET_MS) return;
      if (deps.play(CHIMES[chime])) lastRang = now();
    },
  };
}

export const chimesModule = defineModule({
  name: "chimes",
  needs: [notificationsModule, kvModule],
  boot: (_, ctx) => {
    const kv = ctx.use("kv");
    const player = createWebAudioPlayer({
      events: window,
      createContext: () => new AudioContext(),
      afterPaint: (run) => requestAnimationFrame(() => setTimeout(run)),
    });
    const chimes = createChimes({
      play: player.play,
      mutedUntil: async () => (await kv.read<ChimesMutedUntil>(SETTINGS, CHIMES_MUTED_KEY)) ?? null,
    });
    const stop = ctx.hooks.on("notifications:arrived", ({ row }) => {
      chimes.ring(row.urgency).catch((error) => console.warn("No chime:", error));
    });
    return () => {
      stop();
      player.dispose();
    };
  },
});
